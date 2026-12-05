import {
  type ActionLogPort,
  type LogEntry,
  NotLeaderError,
  type ProposedEntry,
  type ProposeResult,
  type RoleInfo,
} from '../shared/ports/action-log.port';
import type { NodeId } from '../shared/types/envelope';

export interface HandlerErrorRecord {
  offset: number;
  error: unknown;
}

export interface FakeActionLogOptions {
  nodeId?: NodeId;
  initialRole?: Partial<RoleInfo>;
  /**
   * Default true: propose()/replicateCommitted()/commitNoOp() apply synchronously.
   * Set false and call flushApplied() to test read-your-writes waitApplied() (FR-M1-08, KR-05)
   * where propose() resolves { offset } before lastApplied() reaches offset.
   */
  autoApply?: boolean;
  /** Optional observer invoked whenever an onCommitted handler throws. Errors are also recorded in handlerErrors. */
  onHandlerError?: (error: unknown, entry: LogEntry) => void;
}

/**
 * In-memory ActionLogPort matching RaftActionLog semantics (KR-04a, REVIEW.md #23 LSP):
 *  - propose() rejects ONLY with NotLeaderError (NOT_LEADER / NOT_READY) and always resolves { offset, term } after commit;
 *  - ready === true iff role === 'GM' and a NoOp of the current term has committed (FR-M3-06, ADR-03);
 *  - enforces Raft election safety (at most one leader per term, no re-becoming GM in a stepped-down term)
 *    and non-decreasing log terms with higher-term step-down (FR-M3-05);
 *  - delivers every applied offset 1..N once per handler in strict order (replays 1..lastApplied on registration).
 */
export class FakeActionLog implements ActionLogPort {
  readonly handlerErrors: HandlerErrorRecord[] = [];
  private readonly nodeId: NodeId;
  private readonly autoApply: boolean;
  private readonly onHandlerError?: (error: unknown, entry: LogEntry) => void;
  private role: RoleInfo;
  private readonly committed: LogEntry[] = [];
  private readonly termLeader = new Map<number, NodeId>();
  private readonly steppedDownTerms = new Set<number>();
  private appliedOffset = 0;
  private flushing = false;
  private readonly commitHandlers: Array<(entry: LogEntry) => void> = [];
  private readonly roleHandlers: Array<(info: RoleInfo) => void> = [];

  constructor(options: FakeActionLogOptions = {}) {
    this.nodeId = options.nodeId ?? 1;
    this.autoApply = options.autoApply ?? true;
    this.onHandlerError = options.onHandlerError;
    const init = options.initialRole ?? {};
    const role = init.role ?? 'GM';
    const term = init.term ?? 1;
    assertValidTerm(term, 0);
    if (role !== 'GM' && init.ready === true) throw new RangeError('Only a GM node can be ready');

    const leaderId = init.leaderId !== undefined ? init.leaderId : role === 'GM' ? this.nodeId : null;
    const startReady = role === 'GM' ? (init.ready ?? true) : false;
    if (leaderId !== null) this.recordTermLeader(term, leaderId);

    this.role = { role, term, leaderId, ready: false };
    if (startReady) {
      this.appendEntry({ type: 'NoOp', payload: {} }, term);
      if (this.autoApply) this.drainApply();
      this.role = { ...this.role, ready: true };
    }
  }

  async propose(entry: ProposedEntry): Promise<ProposeResult> {
    if (this.role.role !== 'GM') throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    if (!this.role.ready) throw new NotLeaderError(this.role.leaderId, 'NOT_READY');

    const logEntry = this.appendEntry(entry, this.role.term);
    if (this.autoApply) this.drainApply();
    return { offset: logEntry.offset, term: logEntry.term };
  }

  onCommitted(handler: (entry: LogEntry) => void): void {
    const replayEnd = this.appliedOffset;
    const prevFlushing = this.flushing;
    this.flushing = true;
    try {
      for (let i = 0; i < replayEnd; i += 1) {
        this.invokeHandler(handler, this.committed[i]);
      }
    } finally {
      this.flushing = prevFlushing;
    }

    this.commitHandlers.push(handler);
    if (!this.flushing && this.autoApply) this.drainApply();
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

  /** Transitions role/term/readiness respecting Raft election safety; new GM terms start ready=false until NoOp commits. */
  setRole(next: Partial<RoleInfo>): void {
    const term = next.term ?? this.role.term;
    assertValidTerm(term, Math.max(this.role.term, this.lastEntryTerm()));
    const role = next.role ?? this.role.role;
    if (role !== 'GM' && next.ready === true) throw new RangeError('Only a GM node can be ready');

    const leaderId =
      next.leaderId !== undefined
        ? next.leaderId
        : role === 'GM'
          ? this.nodeId
          : role === 'CANDIDATE'
            ? null
            : this.role.leaderId;

    if (role === 'GM' && leaderId !== this.nodeId) {
      throw new RangeError(`GM leaderId must be self (${this.nodeId}), got ${leaderId}`);
    }
    if (leaderId !== null) this.recordTermLeader(term, leaderId);

    if (role !== 'GM') {
      if (this.role.role === 'GM' && term === this.role.term) this.steppedDownTerms.add(term);
      this.role = { role, term, leaderId, ready: false };
      this.emitRoleChanged();
      return;
    }

    const enteredNewLeaderTerm = this.role.role !== 'GM' || term > this.role.term;
    if (enteredNewLeaderTerm) {
      if (this.steppedDownTerms.has(term)) {
        throw new RangeError(`Cannot become GM again in term ${term} after stepping down; advance term`);
      }
      this.role = { role: 'GM', term, leaderId, ready: false };
      this.emitRoleChanged();
      if (next.ready === true) this.commitNoOp();
      return;
    }

    if (next.ready === false && this.role.ready) {
      throw new RangeError('Cannot revert ready to false within the same GM term after NoOp commit');
    }
    if (next.ready === true && !this.role.ready) {
      this.commitNoOp();
      return;
    }
    this.role = { role: 'GM', term, leaderId, ready: this.role.ready };
    this.emitRoleChanged();
  }

  /** Commits the current GM term's NoOp (applying if autoApply=true), then sets ready=true and emits onRoleChanged. */
  commitNoOp(): LogEntry {
    if (this.role.role !== 'GM') throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    const existing = this.findTermNoOp(this.role.term);
    if (existing) return structuredClone(existing);

    const noOp = this.appendEntry({ type: 'NoOp', payload: {} }, this.role.term);
    if (this.autoApply) this.drainApply();
    this.role = { ...this.role, ready: true };
    this.emitRoleChanged();
    return structuredClone(noOp);
  }

  /**
   * Simulates a replicated committed entry from a leader.
   * On a GM, requires a strictly higher term (steps down to BACKUP per FR-M3-05);
   * a GM cannot accept replicated entries from another leader of the same or lower term.
   */
  replicateCommitted(entry: ProposedEntry, term: number = this.role.term): LogEntry {
    if (this.role.role === 'GM' && term <= this.role.term) {
      throw new RangeError(
        `GM in term ${this.role.term} cannot replicate entries from term ${term}; use propose() or a higher term`,
      );
    }
    assertValidTerm(term, this.lastEntryTerm());
    if (term > this.role.term) {
      const nextLeaderId = this.role.role === 'GM' ? null : this.role.leaderId;
      if (this.role.role === 'GM') this.steppedDownTerms.add(this.role.term);
      this.role = { role: 'BACKUP', term, leaderId: nextLeaderId, ready: false };
      this.emitRoleChanged();
    }
    const logEntry = this.appendEntry(entry, term);
    if (this.autoApply) this.drainApply();
    return structuredClone(logEntry);
  }

  /** Drains committed-but-unapplied entries (for autoApply: false mode) and returns the new lastApplied offset. */
  flushApplied(): number {
    this.drainApply();
    return this.appliedOffset;
  }

  entries(): LogEntry[] {
    return this.committed.map((entry) => structuredClone(entry));
  }

  private lastEntryTerm(): number {
    return this.committed.length > 0 ? this.committed[this.committed.length - 1].term : 0;
  }

  private recordTermLeader(term: number, leaderId: NodeId): void {
    const existing = this.termLeader.get(term);
    if (existing !== undefined && existing !== leaderId) {
      throw new RangeError(`Election safety violation: term ${term} already had leader ${existing}, cannot set ${leaderId}`);
    }
    this.termLeader.set(term, leaderId);
  }

  private findTermNoOp(term: number): LogEntry | undefined {
    for (let i = this.committed.length - 1; i >= 0; i -= 1) {
      const entry = this.committed[i];
      if (entry.term < term) return undefined;
      if (entry.term === term && entry.type === 'NoOp') return entry;
    }
    return undefined;
  }

  private emitRoleChanged(): void {
    const snapshot = this.roleInfo();
    for (const handler of [...this.roleHandlers]) handler(snapshot);
  }

  private appendEntry(entry: ProposedEntry, term: number): LogEntry {
    const offset = this.committed.length + 1;
    const logEntry: LogEntry = { ...structuredClone(entry), term, offset };
    this.committed.push(logEntry);
    return logEntry;
  }

  private drainApply(): void {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.appliedOffset < this.committed.length) {
        const next = this.committed[this.appliedOffset];
        this.appliedOffset = next.offset;
        for (const handler of [...this.commitHandlers]) this.invokeHandler(handler, next);
      }
    } finally {
      this.flushing = false;
    }
  }

  private invokeHandler(handler: (entry: LogEntry) => void, entry: LogEntry): void {
    try {
      handler(structuredClone(entry));
    } catch (error) {
      this.handlerErrors.push({ offset: entry.offset, error });
      this.onHandlerError?.(error, structuredClone(entry));
    }
  }
}

function assertValidTerm(term: number, minTerm: number): void {
  if (!Number.isSafeInteger(term) || term < minTerm) {
    throw new RangeError(`Term must be an integer >= ${minTerm}, got ${term}`);
  }
}
