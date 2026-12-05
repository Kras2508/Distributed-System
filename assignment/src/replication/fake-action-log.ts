import {
  type ActionLogPort,
  type LogEntry,
  NotLeaderError,
  type ProposedEntry,
  type ProposeResult,
  type RoleInfo,
} from '../shared/ports/action-log.port';
import type { NodeId } from '../shared/types/envelope';

export interface FakeActionLogOptions {
  nodeId?: NodeId;
  initialRole?: Partial<RoleInfo>;
}

/**
 * In-memory implementation of ActionLogPort for testing and single-node game runs (KR-04a).
 * Preserves the exact behavioral contract of RaftActionLog (LSP, REVIEW.md #23):
 *  - rejects propose() with NotLeaderError when BACKUP/CANDIDATE or GM not ready;
 *  - assigns gap-free strictly increasing offsets starting at 1;
 *  - invokes onCommitted handlers once per offset in strict offset order (even under re-entrant propose).
 */
export class FakeActionLog implements ActionLogPort {
  private readonly nodeId: NodeId;
  private role: RoleInfo;
  private readonly committed: LogEntry[] = [];
  private appliedOffset = 0;
  private flushing = false;
  private readonly commitHandlers: Array<(entry: LogEntry) => void> = [];
  private readonly roleHandlers: Array<(info: RoleInfo) => void> = [];

  constructor(options: FakeActionLogOptions = {}) {
    this.nodeId = options.nodeId ?? 1;
    const init = options.initialRole ?? {};
    const role = init.role ?? 'GM';
    const term = init.term ?? 1;
    assertValidTerm(term, 0);
    if (role !== 'GM' && init.ready === true) {
      throw new RangeError('Only a GM node can be ready');
    }
    const leaderId =
      init.leaderId !== undefined ? init.leaderId : role === 'GM' ? this.nodeId : null;
    const ready = role === 'GM' ? (init.ready ?? true) : false;
    this.role = { role, term, leaderId, ready };
  }

  async propose(entry: ProposedEntry): Promise<ProposeResult> {
    if (this.role.role !== 'GM') {
      throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    }
    if (!this.role.ready) {
      throw new NotLeaderError(this.role.leaderId, 'NOT_READY');
    }

    const logEntry = this.appendAndDrain(entry, this.role.term);
    return { offset: logEntry.offset, term: logEntry.term };
  }

  onCommitted(handler: (entry: LogEntry) => void): void {
    this.commitHandlers.push(handler);
  }

  onRoleChanged(handler: (info: RoleInfo) => void): void {
    this.roleHandlers.push(handler);
  }

  lastApplied(): number {
    return this.appliedOffset;
  }

  roleInfo(): RoleInfo {
    return { ...this.role };
  }

  /** Test helper: transitions node role/term/readiness and notifies onRoleChanged listeners. */
  setRole(next: Partial<RoleInfo>): void {
    const term = next.term ?? this.role.term;
    assertValidTerm(term, this.role.term);

    const role = next.role ?? this.role.role;
    if (role !== 'GM' && next.ready === true) {
      throw new RangeError('Only a GM node can be ready');
    }

    const leaderId =
      next.leaderId !== undefined
        ? next.leaderId
        : role === 'GM'
          ? this.nodeId
          : role === 'CANDIDATE'
            ? null
            : this.role.leaderId;
    const ready = role === 'GM' ? (next.ready ?? this.role.ready) : false;

    this.role = { role, term, leaderId, ready };
    const snapshot = this.roleInfo();
    for (const handler of [...this.roleHandlers]) {
      handler(snapshot);
    }
  }

  /** Test helper: simulates a committed entry arriving via replication on any role (e.g. BACKUP). */
  replicateCommitted(entry: ProposedEntry, term: number = this.role.term): LogEntry {
    assertValidTerm(term, 0);
    return structuredClone(this.appendAndDrain(entry, term));
  }

  /** Test helper: returns a defensive copy of all committed log entries in offset order. */
  entries(): LogEntry[] {
    return this.committed.map((entry) => structuredClone(entry));
  }

  private appendAndDrain(entry: ProposedEntry, term: number): LogEntry {
    const offset = this.committed.length + 1;
    const cloned = structuredClone(entry);
    const logEntry: LogEntry = { ...cloned, term, offset };
    this.committed.push(logEntry);
    this.drainApply();
    return logEntry;
  }

  private drainApply(): void {
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    try {
      while (this.appliedOffset < this.committed.length) {
        const next = this.committed[this.appliedOffset];
        this.appliedOffset = next.offset;
        for (const handler of [...this.commitHandlers]) {
          handler(structuredClone(next));
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}

function assertValidTerm(term: number, minTerm: number): void {
  if (!Number.isSafeInteger(term) || term < minTerm) {
    throw new RangeError(`Term must be an integer >= ${minTerm}, got ${term}`);
  }
}
