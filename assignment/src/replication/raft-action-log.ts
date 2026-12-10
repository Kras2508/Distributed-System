import type { ConsensusModule } from '../cluster/consensus';
import type {
  ActionLogPort,
  LogEntry,
  ProposedEntry,
  ProposeResult,
  RoleInfo,
} from '../shared/ports/action-log.port';
import type { LogStore } from './log-store';
import type { ReplicationService } from './replication.service';

/** Dependencies required to construct `RaftActionLog`. */
export type RaftActionLogDeps = {
  consensus: ConsensusModule;
  replication: ReplicationService;
  /** Source of the committed entries replayed to a handler when it subscribes. */
  log: LogStore;
  /** Offsets up to this one are covered by the loaded snapshot and are not replayed (default 0: replay from 1). */
  initialReplayOffset?: number;
  /**
   * A handler threw on `entry`: the other handlers still get it and later entries keep flowing, so this sink
   * must fail-stop the node (startCore exits the process) or the node runs on with a state the others lack.
   */
  onHandlerError: (err: unknown, entry: LogEntry) => void;
};

/** Adapts `ConsensusModule` and `ReplicationService` to the `ActionLogPort` contract. */
export class RaftActionLog implements ActionLogPort {
  private readonly consensus: ConsensusModule;
  private readonly replication: ReplicationService;
  private readonly log: LogStore;
  private readonly initialReplayOffset: number;
  private readonly onHandlerError: (err: unknown, entry: LogEntry) => void;

  constructor(deps: RaftActionLogDeps) {
    this.consensus = deps.consensus;
    this.replication = deps.replication;
    this.log = deps.log;
    this.initialReplayOffset = deps.initialReplayOffset ?? 0;
    this.onHandlerError = deps.onHandlerError;
  }

  /** Proposes a log entry on the ready GM and resolves once committed to a majority. */
  propose(entry: ProposedEntry): Promise<ProposeResult> {
    return this.replication.propose(entry);
  }

  /**
   * Like FakeActionLog: first replays every entry already applied (after `initialReplayOffset`) in offset
   * order, then delivers live commits, so a handler registered late (a new GM's 2PC coordinator, GameNode)
   * still sees the whole committed log once. Each handler gets its own copy of the entry.
   */
  onCommitted(handler: (entry: LogEntry) => void): void {
    const deliver = (entry: LogEntry): void => {
      // Also on the live path: a handler registered before replication.start() gets start()'s replay here.
      if (entry.offset <= this.initialReplayOffset) return;
      try {
        handler(structuredClone(entry));
      } catch (err) {
        this.onHandlerError(err, entry);
      }
    };
    for (let offset = this.initialReplayOffset + 1; offset <= this.replication.lastApplied(); offset++) {
      const entry = this.log.get(offset);
      if (!entry) break;
      deliver(entry);
    }
    this.replication.onCommitted(deliver);
  }

  /** Subscribes `handler` to Raft role and readiness transitions. */
  onRoleChanged(handler: (info: RoleInfo) => void): void {
    this.consensus.onRoleChanged(handler);
  }

  /** Returns the highest log offset applied to commit listeners. */
  lastApplied(): number {
    return this.replication.lastApplied();
  }

  /** Returns the node's current Raft role, term, leader, and readiness state. */
  roleInfo(): RoleInfo {
    return this.consensus.roleInfo();
  }
}
