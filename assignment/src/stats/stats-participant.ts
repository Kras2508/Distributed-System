/**
 * Stats service, the 2PC participant (KR-10a, FR-M6-05, docs/07 §7.10). Owner: Kras.
 * Keeps game results in its own storage, independent of the game cluster. PREPARE writes the result to `pending`
 * and makes it durable BEFORE voting COMMIT; the decision then moves it to `committed` or drops it. Both steps are
 * idempotent by txId, because a new GM resends whatever the old one may not have finished.
 * `reject` (CLI flag --reject) votes ABORT on every new transaction, to demo the abort path.
 */

export interface GameResult {
  winner: string;
  /** Offset of the GameEnded entry, identifies the game in the cluster's log. */
  gameEndedOffset: number;
}

export type Vote = 'VOTE-COMMIT' | 'VOTE-ABORT';
export type Decision = 'COMMIT' | 'ABORT';

export interface StatsData {
  pending: Record<string, GameResult>;
  committed: Record<string, GameResult>;
  aborted: string[];
}

/** Durable storage of the participant (a JSON file written with fsync + rename in production). */
export interface StatsStore {
  load(): Promise<StatsData | null>;
  save(data: StatsData): Promise<void>;
}

const empty = (): StatsData => ({ pending: {}, committed: {}, aborted: [] });

export class StatsParticipant {
  private data: StatsData | null = null;
  /** Serializes requests so two concurrent messages never interleave a read-modify-write of the file. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: StatsStore,
    private readonly opts: { reject?: boolean } = {},
  ) {}

  prepare(txId: string, result: GameResult): Promise<Vote> {
    return this.serial(async (d) => {
      if (d.committed[txId] || d.pending[txId]) return 'VOTE-COMMIT';
      if (d.aborted.includes(txId)) return 'VOTE-ABORT';
      if (this.opts.reject) {
        d.aborted.push(txId);
        await this.store.save(d);
        return 'VOTE-ABORT';
      }
      d.pending[txId] = result;
      await this.store.save(d); // durable before the vote: after COMMIT it must still have the result
      return 'VOTE-COMMIT';
    });
  }

  decide(txId: string, decision: Decision): Promise<'ACK'> {
    return this.serial(async (d) => {
      const result = d.pending[txId];
      delete d.pending[txId];
      if (decision === 'COMMIT' && result) d.committed[txId] = result;
      if (decision === 'ABORT' && !d.aborted.includes(txId) && !d.committed[txId]) d.aborted.push(txId);
      await this.store.save(d);
      return 'ACK' as const;
    });
  }

  /** Snapshot of the stored data (for the CLI and tests). */
  async snapshot(): Promise<StatsData> {
    return this.serial(async (d) => structuredClone(d));
  }

  private serial<T>(fn: (d: StatsData) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      this.data ??= (await this.store.load()) ?? empty();
      return fn(this.data);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
