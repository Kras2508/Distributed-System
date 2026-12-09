/**
 * 2PC coordinator for recording a game result in the Stats service (KR-10b, FR-M6-05, docs/07 §7.10). Owner: Kras.
 * Runs on every node, acts only on the ready GM. Each step is an entry in the replicated log, so a new GM continues
 * where the old one stopped (Paxos Commit idea, Ch7: the coordinator's decision is replicated, not lost with it):
 *   GameEnded ──► propose StatsTxPrepare{txId}
 *   StatsTxPrepare ──► PREPARE to Stats; VOTE-COMMIT → COMMIT, VOTE-ABORT or no reply → ABORT ──► propose StatsTxDecision
 *   StatsTxDecision ──► send the decision until Stats acks ──► propose StatsTxDone
 * The participant is idempotent by txId, so resending PREPARE or the decision after a GM change is safe.
 */
import type { ActionLogPort, LogEntry, ProposedEntry } from '../shared/ports/action-log.port';
import type { Decision, GameResult, Vote } from './stats-participant';

/** RPC to the Stats service (docs/08 §8.1: StatsPrepare / StatsDecision). Never throws: no reply → null / false. */
export interface StatsClient {
  prepare(txId: string, result: GameResult, timeoutMs: number): Promise<Vote | null>;
  decide(txId: string, decision: Decision, timeoutMs: number): Promise<boolean>;
}

export interface CoordinatorDeps {
  actionLog: ActionLogPort;
  stats: StatsClient;
  timeoutMs?: number;
  retryMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onError?: (err: unknown) => void;
}

interface Tx {
  result: GameResult;
  prepared: boolean;
  decision?: Decision;
  done: boolean;
}

export const txIdOf = (gameEndedOffset: number) => `game-${gameEndedOffset}`;

export class TwoPhaseCoordinator {
  /** Transactions rebuilt from the committed log (replayed on attach, so a restarted node knows them too). */
  private readonly txs = new Map<string, Tx>();
  private readonly running = new Set<string>();
  private readonly timeoutMs: number;
  private readonly retryMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: CoordinatorDeps) {
    this.timeoutMs = deps.timeoutMs ?? 2000;
    this.retryMs = deps.retryMs ?? 500;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  attach(): void {
    this.deps.actionLog.onCommitted((e) => this.onCommitted(e));
    this.deps.actionLog.onRoleChanged((info) => {
      if (info.role === 'GM' && info.ready) this.resumeAll();
    });
    this.resumeAll();
  }

  /** Transaction states, for tests and the admin view. */
  status(): Record<string, { decision?: Decision; done: boolean }> {
    return Object.fromEntries([...this.txs].map(([id, t]) => [id, { decision: t.decision, done: t.done }]));
  }

  private onCommitted(e: LogEntry): void {
    const p = e.payload as { txId?: string; decision?: Decision; winner?: string };
    if (e.type === 'GameEnded') {
      this.txs.set(txIdOf(e.offset), { result: { winner: String(p.winner), gameEndedOffset: e.offset }, prepared: false, done: false });
      this.drive(txIdOf(e.offset));
      return;
    }
    const tx = p.txId !== undefined ? this.txs.get(p.txId) : undefined;
    if (!tx) return;
    if (e.type === 'StatsTxPrepare') tx.prepared = true;
    if (e.type === 'StatsTxDecision' && !tx.decision) tx.decision = p.decision;
    if (e.type === 'StatsTxDone') tx.done = true;
  }

  private resumeAll(): void {
    for (const [id, tx] of this.txs) if (!tx.done) this.drive(id);
  }

  private servingGm(): boolean {
    const r = this.deps.actionLog.roleInfo();
    return r.role === 'GM' && r.ready;
  }

  /** One driver per transaction; each loop turn re-reads the committed state and does the next step. */
  private drive(txId: string): void {
    if (this.running.has(txId) || !this.servingGm()) return;
    this.running.add(txId);
    void this.loop(txId)
      .catch((err: unknown) => this.deps.onError?.(err))
      .finally(() => this.running.delete(txId));
  }

  private async loop(txId: string): Promise<void> {
    const tx = this.txs.get(txId)!;
    while (!tx.done && this.servingGm()) {
      if (!tx.prepared) {
        await this.propose({ type: 'StatsTxPrepare', payload: { txId } });
      } else if (!tx.decision) {
        const vote = await this.deps.stats.prepare(txId, tx.result, this.timeoutMs);
        if (tx.decision) continue; // decided meanwhile (e.g. by an earlier GM's entry arriving late)
        await this.propose({ type: 'StatsTxDecision', payload: { txId, decision: vote === 'VOTE-COMMIT' ? 'COMMIT' : 'ABORT' } });
      } else if (await this.deps.stats.decide(txId, tx.decision, this.timeoutMs)) {
        await this.propose({ type: 'StatsTxDone', payload: { txId } });
      } else {
        await this.sleep(this.retryMs); // Stats down: keep resending the decision while this node is GM
      }
    }
  }

  /** propose() resolves after commit; onCommitted has updated `txs` by then. */
  private async propose(entry: ProposedEntry): Promise<void> {
    await this.deps.actionLog.propose(entry);
  }
}
