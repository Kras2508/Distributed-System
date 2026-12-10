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

/** Thrown by every later call once a handler threw in default (crash) mode: models crash-recovery (A1). */
export class FakeLogCrashedError extends Error {
  constructor(
    public readonly handlerError: unknown,
    public readonly offset: number,
  ) {
    super(`FakeActionLog crashed: onCommitted handler threw at offset ${offset}: ${String(handlerError)}`);
    this.name = 'FakeLogCrashedError';
  }
}

export interface FakeActionLogOptions {
  nodeId?: NodeId;
  initialRole?: Partial<RoleInfo>;
  /** Default true (apply on commit). false + flushApplied() tests waitApplied() (FR-M1-08, KR-05). */
  autoApply?: boolean;
  /** Opt-in record-only mode; when omitted, the first handler exception crashes the fake. */
  onHandlerError?: (error: unknown, entry: LogEntry) => void;
}

/**
 * In-memory ActionLogPort matching RaftActionLog semantics (KR-04a, REVIEW.md #23 LSP):
 *  - propose() resolves { offset, term } once committed; it rejects with NotLeaderError (NOT_LEADER / NOT_READY),
 *    or with FakeLogCrashedError only after the fake has crashed;
 *  - ready === true iff role === 'GM' and the NoOp of the current term has committed (FR-M3-06, ADR-03);
 *  - election safety (Ch9): at most one leader per term; becoming GM requires a term with no entries yet
 *    and never a term this node already stepped down from; higher replicated term steps down (FR-M3-05);
 *  - every applied offset 1..N is delivered once per handler in strict order (replayed on registration).
 */
export class FakeActionLog implements ActionLogPort {
  readonly handlerErrors: HandlerErrorRecord[] = [];
  private readonly nodeId: NodeId;
  private readonly autoApply: boolean;
  private readonly onHandlerError?: (error: unknown, entry: LogEntry) => void;
  private role: RoleInfo;
  private crashed: FakeLogCrashedError | null = null;
  private readonly committed: LogEntry[] = [];
  private readonly termLeader = new Map<number, NodeId>();
  private readonly steppedDownTerms = new Set<number>();
  private appliedOffset = 0;
  private flushing = false;
  private readonly commitHandlers: Array<{ fn: (entry: LogEntry) => void; delivered: number }> = [];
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
    assertLeaderShape(role, leaderId, this.nodeId);
    if (leaderId !== null) this.recordTermLeader(term, leaderId);

    this.role = { role, term, leaderId, ready: false };
    if (role === 'GM' && (init.ready ?? true)) {
      this.appendEntry({ type: 'NoOp', payload: {} }, term);
      if (this.autoApply) this.drainApply();
      this.role = { ...this.role, ready: true };
    }
  }

  /** The crash caused by a throwing onCommitted handler (default mode), or null. */
  get crashError(): FakeLogCrashedError | null {
    return this.crashed;
  }

  async propose(entry: ProposedEntry): Promise<ProposeResult> {
    this.assertAlive();
    if (this.role.role !== 'GM') throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    if (!this.role.ready) throw new NotLeaderError(this.role.leaderId, 'NOT_READY');
    const logEntry = this.appendEntry(entry, this.role.term);
    if (this.autoApply) this.drainApply();
    return { offset: logEntry.offset, term: logEntry.term };
  }

  onCommitted(handler: (entry: LogEntry) => void): void {
    this.assertAlive();
    const record = { fn: handler, delivered: 0 };
    const prevFlushing = this.flushing;
    this.flushing = true;
    try {
      for (let i = 0; i < this.appliedOffset; i += 1) {
        record.delivered = i + 1;
        if (!this.invokeHandler(handler, this.committed[i])) break;
      }
    } finally {
      this.flushing = prevFlushing;
    }
    this.assertAlive();
    this.commitHandlers.push(record);
    if (!this.flushing && this.autoApply) this.drainApply();
  }

  onRoleChanged(handler: (info: RoleInfo) => void): void {
    this.roleHandlers.push(handler);
  }

  lastApplied(): number {
    this.assertAlive();
    return this.appliedOffset;
  }

  roleInfo(): RoleInfo {
    return { ...this.role };
  }

  /** Changes role/term/readiness under Raft rules; a new GM term starts ready=false until its NoOp commits. */
  setRole(next: Partial<RoleInfo>): void {
    this.assertAlive();
    const term = next.term ?? this.role.term;
    assertValidTerm(term, Math.max(this.role.term, this.lastEntryTerm()));
    const role = next.role ?? this.role.role;
    if (role !== 'GM' && next.ready === true) throw new RangeError('Only a GM node can be ready');
    const leaderId =
      next.leaderId !== undefined
        ? next.leaderId
        : role === 'GM'
          ? this.nodeId
          : role === 'CANDIDATE' || this.role.role === 'GM' || term > this.role.term
            ? null
            : this.role.leaderId;
    assertLeaderShape(role, leaderId, this.nodeId);

    const enteringGM = role === 'GM' && (this.role.role !== 'GM' || term > this.role.term);
    if (enteringGM && (term <= this.lastEntryTerm() || this.steppedDownTerms.has(term))) {
      throw new RangeError(`Cannot become GM in term ${term}: term already has entries or this node stepped down in it`);
    }
    if (leaderId !== null) this.recordTermLeader(term, leaderId);

    if (role !== 'GM') {
      if (this.role.role === 'GM') this.steppedDownTerms.add(this.role.term);
      this.role = { role, term, leaderId, ready: false };
      this.emitRoleChanged();
      return;
    }
    if (enteringGM) {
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

  /** Commits this GM term's NoOp, then ready=true. Idempotent: an existing NoOp of this term means ready already. */
  commitNoOp(): LogEntry {
    this.assertAlive();
    if (this.role.role !== 'GM') throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    const existing = this.committed.find((e) => e.term === this.role.term && e.type === 'NoOp');
    if (existing) return structuredClone(existing);

    const noOp = this.appendEntry({ type: 'NoOp', payload: {} }, this.role.term);
    if (this.autoApply) this.drainApply();
    this.role = { ...this.role, ready: true };
    this.emitRoleChanged();
    return structuredClone(noOp);
  }

  /**
   * Entry of `term` sent by leader `leaderId`. Like Raft's term rule (FR-M3-05): term < currentTerm is rejected
   * with no state change; a higher term steps down; a GM also rejects same-term replication (sole writer).
   */
  replicateCommitted(entry: ProposedEntry, term: number = this.role.term, leaderId?: NodeId): LogEntry {
    this.assertAlive();
    if (term < this.role.term || (this.role.role === 'GM' && term === this.role.term)) {
      throw new RangeError(`Stale replication: term ${term} rejected by ${this.role.role} of term ${this.role.term}`);
    }
    assertValidTerm(term, this.lastEntryTerm());
    if (leaderId === this.nodeId) throw new RangeError('Replicated entries must come from another leader');

    if (term > this.role.term) {
      const newLeader = leaderId ?? null;
      if (newLeader !== null) this.recordTermLeader(term, newLeader);
      if (this.role.role === 'GM') this.steppedDownTerms.add(this.role.term);
      this.role = { role: 'BACKUP', term, leaderId: newLeader, ready: false };
      this.emitRoleChanged();
    } else if (this.role.role === 'CANDIDATE' || (leaderId !== undefined && leaderId !== this.role.leaderId)) {
      const nextLeader = leaderId ?? this.role.leaderId;
      if (nextLeader !== null) this.recordTermLeader(this.role.term, nextLeader);
      this.role = { role: 'BACKUP', term: this.role.term, leaderId: nextLeader, ready: false };
      this.emitRoleChanged();
    }
    const logEntry = this.appendEntry(entry, term);
    if (this.autoApply) this.drainApply();
    return structuredClone(logEntry);
  }

  /** Applies committed-but-unapplied entries (autoApply: false mode); returns the new lastApplied. */
  flushApplied(): number {
    this.assertAlive();
    this.drainApply();
    this.assertAlive();
    return this.appliedOffset;
  }

  entries(): LogEntry[] {
    return this.committed.map((entry) => structuredClone(entry));
  }

  private assertAlive(): void {
    if (this.crashed) throw this.crashed;
  }

  private lastEntryTerm(): number {
    return this.committed.length > 0 ? this.committed[this.committed.length - 1].term : 0;
  }

  private recordTermLeader(term: number, leaderId: NodeId): void {
    const existing = this.termLeader.get(term);
    if (existing !== undefined && existing !== leaderId) {
      throw new RangeError(`Election safety: term ${term} already has leader ${existing}, cannot also have ${leaderId}`);
    }
    this.termLeader.set(term, leaderId);
  }

  private emitRoleChanged(): void {
    const snapshot = this.roleInfo();
    for (const handler of [...this.roleHandlers]) handler(snapshot);
  }

  private appendEntry(entry: ProposedEntry, term: number): LogEntry {
    const logEntry: LogEntry = { ...structuredClone(entry), term, offset: this.committed.length + 1 };
    this.committed.push(logEntry);
    return logEntry;
  }

  private drainApply(): void {
    if (this.flushing || this.crashed) return;
    this.flushing = true;
    try {
      while (!this.crashed && this.appliedOffset < this.committed.length) {
        const next = this.committed[this.appliedOffset];
        for (let i = 0; i < this.commitHandlers.length && !this.crashed; i += 1) {
          const entry = this.commitHandlers[i];
          if (entry.delivered >= next.offset) continue;
          entry.delivered = next.offset;
          if (!this.invokeHandler(entry.fn, next)) break;
        }
        if (!this.crashed) this.appliedOffset = next.offset;
      }
    } finally {
      this.flushing = false;
    }
  }

  /** Returns false when the handler threw and the fake crashed (default mode). */
  private invokeHandler(handler: (entry: LogEntry) => void, entry: LogEntry): boolean {
    try {
      handler(structuredClone(entry));
      return true;
    } catch (error) {
      this.handlerErrors.push({ offset: entry.offset, error });
      if (this.onHandlerError) {
        this.onHandlerError(error, structuredClone(entry));
        return true;
      }
      this.crashed = new FakeLogCrashedError(error, entry.offset);
      return false;
    }
  }
}

function assertValidTerm(term: number, minTerm: number): void {
  if (!Number.isSafeInteger(term) || term < minTerm) {
    throw new RangeError(`Term must be an integer >= ${minTerm}, got ${term}`);
  }
}

function assertLeaderShape(role: RoleInfo['role'], leaderId: NodeId | null, selfId: NodeId): void {
  if (role === 'GM' && leaderId !== selfId) throw new RangeError(`GM leaderId must be self (${selfId}), got ${leaderId}`);
  if (role !== 'GM' && leaderId === selfId) throw new RangeError(`A ${role} cannot name itself (${selfId}) as leader`);
}
