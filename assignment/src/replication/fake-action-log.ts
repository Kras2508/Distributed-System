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
  /**
   * Default true: propose()/replicateCommitted() deliver onCommitted synchronously (so lastApplied() >= offset
   * immediately on resolve). Set false and call flushApplied() to test read-your-writes waitApplied() (KR-05).
   */
  autoApply?: boolean;
  /**
   * Optional error observer for exceptions thrown inside onCommitted handlers.
   * When provided, propose() always resolves { offset, term } after commit (matching ActionLogPort).
   * When omitted, handler errors are rethrown per-offset so bugs in apply() fail tests loudly.
   */
  onHandlerError?: (error: unknown, entry: LogEntry) => void;
}

/**
 * In-memory ActionLogPort matching RaftActionLog semantics (KR-04a, REVIEW.md #23 LSP):
 *  - rejects propose() with NotLeaderError when BACKUP/CANDIDATE or GM not ready;
 *  - ready === true iff role === 'GM' and a NoOp of the current term has committed (FR-M3-06, ADR-03);
 *  - gap-free offsets from 1, non-decreasing terms (role.term >= lastEntryTerm);
 *  - delivers every applied offset 1..N once per handler in strict order (replays on registration).
 */
export class FakeActionLog implements ActionLogPort {
  private readonly nodeId: NodeId;
  private readonly autoApply: boolean;
  private readonly onHandlerError?: (error: unknown, entry: LogEntry) => void;
  private role: RoleInfo;
  private readonly committed: LogEntry[] = [];
  private appliedOffset = 0;
  private flushing = false;
  private readonly errorsByOffset = new Map<number, unknown[]>();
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
    if (role !== 'GM' && init.ready === true) {
      throw new RangeError('Only a GM node can be ready');
    }
    const leaderId = init.leaderId !== undefined ? init.leaderId : role === 'GM' ? this.nodeId : null;
    const startReady = role === 'GM' ? (init.ready ?? true) : false;

    this.role = { role, term, leaderId, ready: false };
    if (startReady) {
      this.appendEntry({ type: 'NoOp', payload: {} }, term);
      this.drainApply();
      this.role = { ...this.role, ready: true };
    }
  }

  async propose(entry: ProposedEntry): Promise<ProposeResult> {
    if (this.role.role !== 'GM') throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    if (!this.role.ready) throw new NotLeaderError(this.role.leaderId, 'NOT_READY');

    const logEntry = this.appendEntry(entry, this.role.term);
    if (this.autoApply) {
      const deferred = this.flushing;
      this.drainApply();
      if (deferred) await Promise.resolve();
      rethrowIfAny(this.takeOffsetErrors(logEntry.offset));
    }
    return { offset: logEntry.offset, term: logEntry.term };
  }

  onCommitted(handler: (entry: LogEntry) => void): void {
    const replayEnd = this.appliedOffset;
    const replayErrors: unknown[] = [];
    const prevFlushing = this.flushing;
    this.flushing = true;
    try {
      for (let i = 0; i < replayEnd; i += 1) {
        this.invokeHandler(handler, this.committed[i], replayErrors);
      }
    } finally {
      this.flushing = prevFlushing;
    }

    this.commitHandlers.push(handler);
    if (!this.flushing && this.autoApply) this.drainApply();
    rethrowIfAny(replayErrors);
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

  /** Transitions role/term/readiness per Raft rules; new GM terms always start ready=false until NoOp commits. */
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

    if (role !== 'GM') {
      this.role = { role, term, leaderId, ready: false };
      this.emitRoleChanged();
      return;
    }

    const enteredNewLeaderTerm = this.role.role !== 'GM' || term > this.role.term;
    if (enteredNewLeaderTerm) {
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

  /** Commits and applies the current GM term's NoOp, then marks ready=true even if a handler throws. */
  commitNoOp(): LogEntry {
    if (this.role.role !== 'GM') throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    const existing = this.findTermNoOp(this.role.term);
    if (existing) {
      if (!this.role.ready) {
        this.role = { ...this.role, ready: true };
        this.emitRoleChanged();
      }
      return structuredClone(existing);
    }

    const noOp = this.appendEntry({ type: 'NoOp', payload: {} }, this.role.term);
    this.drainApply();
    const errors = this.takeOffsetErrors(noOp.offset);
    if (this.role.role === 'GM' && !this.role.ready) {
      this.role = { ...this.role, ready: true };
      this.emitRoleChanged();
    }
    rethrowIfAny(errors);
    return structuredClone(noOp);
  }

  /** Simulates a replicated committed entry on any role; enforces non-decreasing term and higher-term step-down. */
  replicateCommitted(entry: ProposedEntry, term: number = this.role.term): LogEntry {
    assertValidTerm(term, this.lastEntryTerm());
    if (term > this.role.term) {
      const nextLeaderId = this.role.role === 'GM' ? null : this.role.leaderId;
      this.role = { role: 'BACKUP', term, leaderId: nextLeaderId, ready: false };
      this.emitRoleChanged();
    }
    const logEntry = this.appendEntry(entry, term);
    if (this.autoApply) {
      this.drainApply();
      rethrowIfAny(this.takeOffsetErrors(logEntry.offset));
    }
    return structuredClone(logEntry);
  }

  /** Drains committed-but-unapplied entries (for autoApply: false mode) and returns the new lastApplied offset. */
  flushApplied(): number {
    this.drainApply();
    const allErrors: unknown[] = [];
    for (const errs of this.errorsByOffset.values()) allErrors.push(...errs);
    this.errorsByOffset.clear();
    rethrowIfAny(allErrors);
    return this.appliedOffset;
  }

  entries(): LogEntry[] {
    return this.committed.map((entry) => structuredClone(entry));
  }

  private lastEntryTerm(): number {
    return this.committed.length > 0 ? this.committed[this.committed.length - 1].term : 0;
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
        const offsetErrors: unknown[] = [];
        for (const handler of [...this.commitHandlers]) this.invokeHandler(handler, next, offsetErrors);
        if (offsetErrors.length > 0) this.errorsByOffset.set(next.offset, offsetErrors);
      }
    } finally {
      this.flushing = false;
    }
  }

  private invokeHandler(handler: (entry: LogEntry) => void, entry: LogEntry, errors: unknown[]): void {
    try {
      handler(structuredClone(entry));
    } catch (error) {
      if (this.onHandlerError) this.onHandlerError(error, structuredClone(entry));
      else errors.push(error);
    }
  }

  private takeOffsetErrors(offset: number): unknown[] {
    const errors = this.errorsByOffset.get(offset) ?? [];
    this.errorsByOffset.delete(offset);
    return errors;
  }
}

function assertValidTerm(term: number, minTerm: number): void {
  if (!Number.isSafeInteger(term) || term < minTerm) {
    throw new RangeError(`Term must be an integer >= ${minTerm}, got ${term}`);
  }
}

function rethrowIfAny(errors: unknown[]): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Multiple onCommitted handlers failed');
}
