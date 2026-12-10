import { createInitialGameState, type GameState } from '../game/game-state';
import { hashState } from '../game/hash';
import { PhaseController, type PhaseTimers } from '../game/phase-controller';
import { decodeState, encodeState } from '../game/snapshot-codec';
import { apply, lookupProcessed } from '../game/state-machine';
import type { ActionLogPort, LogEntry } from '../shared/ports/action-log.port';
import type { ProcessedResult, SnapshotPort } from '../shared/ports/hooks.port';
import type { EntryType } from '../shared/types/entries';
import { AppliedTracker } from './applied-tracker';
import { EventPublisher } from './event-publisher';

export interface GameNodeDeps {
  actionLog: ActionLogPort;
  snapshots?: SnapshotPort;
  deadlines: { NIGHT: number; DAY: number };
  timers: PhaseTimers;
  onError?: (err: unknown) => void;
  onProposed?: (type: EntryType) => void;
}

/**
 * The game side of one node (KR-04, KR-07): applies every committed entry in offset order, publishes the
 * resulting events, wakes clients waiting for read-your-writes, saves a snapshot after each PhaseStarted,
 * and lets the PhaseController drive the game when this node is the ready GM.
 */
export class GameNode {
  readonly publisher = new EventPublisher();
  readonly applied = new AppliedTracker();
  private current: GameState = createInitialGameState();
  private controller: PhaseController | null = null;
  private deps: GameNodeDeps | null = null;

  get state(): GameState {
    return this.current;
  }

  /** Hooks for the cluster core (hooks.port): usable before attach(). */
  lookupProcessed = (requestId: string): ProcessedResult | undefined => lookupProcessed(this.current, requestId);
  stateHash = (): string => hashState(this.current);

  /** Restores the last snapshot (if any), then follows the log; entries already in the snapshot are skipped. */
  async attach(deps: GameNodeDeps): Promise<void> {
    this.deps = deps;
    const snap = deps.snapshots ? await deps.snapshots.load() : null;
    if (snap) {
      // The core delivers the whole log from offset 1 and onCommitted below skips offsets ≤ lastIncludedOffset, so
      // a bad snapshot would never be corrected by the log: the state would silently diverge. Refuse loudly instead.
      if (typeof snap.state !== 'string') throw new Error('snapshot state is not canonical JSON');
      const restored = decodeState(snap.state);
      if (hashState(restored) !== snap.stateHash) throw new Error(`snapshot hash mismatch at offset ${snap.lastIncludedOffset}`);
      this.current = restored;
      this.applied.notify(snap.lastIncludedOffset);
    }
    this.controller = new PhaseController({
      actionLog: deps.actionLog,
      state: () => this.current,
      deadlines: deps.deadlines,
      timers: deps.timers,
      onError: deps.onError,
      onProposed: deps.onProposed,
    });
    deps.actionLog.onCommitted((entry) => this.onCommitted(entry));
    this.controller.attach();
  }

  stop(): void {
    this.controller?.stop();
  }

  private onCommitted(entry: LogEntry): void {
    if (entry.offset <= this.applied.lastApplied) return;
    const out = apply(this.current, entry);
    this.current = out.state;
    this.publisher.publish(out.events);
    this.applied.notify(entry.offset);
    if (entry.type === 'PhaseStarted' && out.result.ok) this.saveSnapshot(entry);
    this.controller?.onApplied(entry);
  }

  private saveSnapshot(entry: LogEntry): void {
    const snapshots = this.deps?.snapshots;
    if (!snapshots) return;
    const encoded = encodeState(this.current);
    snapshots
      .save({ lastIncludedOffset: entry.offset, lastIncludedTerm: entry.term, ...encoded })
      .catch((err: unknown) => this.deps?.onError?.(err));
  }
}
