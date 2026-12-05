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
  log?: LogStore;
  initialReplayOffset?: number;
};

/** Adapts `ConsensusModule` and `ReplicationService` to the `ActionLogPort` contract. */
export class RaftActionLog implements ActionLogPort {
  private readonly consensus: ConsensusModule;
  private readonly replication: ReplicationService;
  private readonly log?: LogStore;
  private readonly initialReplayOffset: number;

  constructor(deps: RaftActionLogDeps) {
    this.consensus = deps.consensus;
    this.replication = deps.replication;
    this.log = deps.log;
    this.initialReplayOffset = deps.initialReplayOffset ?? 0;
  }

  /** Proposes a log entry on the ready GM and resolves once committed to a majority. */
  propose(entry: ProposedEntry): Promise<ProposeResult> {
    return this.replication.propose(entry);
  }

  /**
   * Replays already-applied committed entries after `initialReplayOffset` in ascending order,
   * then subscribes `handler` to subsequent live commits.
   */
  onCommitted(handler: (entry: LogEntry) => void): void {
    const applied = this.replication.lastApplied();
    if (this.log && applied > this.initialReplayOffset) {
      const startOffset = Math.max(1, this.initialReplayOffset + 1);
      for (let offset = startOffset; offset <= applied; offset++) {
        const entry = this.log.get(offset);
        if (!entry) break;
        handler(entry);
      }
    }
    this.replication.onCommitted(handler);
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
