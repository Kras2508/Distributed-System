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
   * Optional error observer for exceptions thrown inside onCommitted handlers.
   * When omitted, handler exceptions are rethrown after draining so bugs in apply() fail tests loudly.
   */
  onHandlerError?: (error: unknown, entry: LogEntry) => void;
}

/**
 * In-memory implementation of ActionLogPort for testing and single-node game runs (KR-04a).
 * Preserves the exact behavioral contract of RaftActionLog (LSP, REVIEW.md #23):
 *  - rejects propose() with NotLeaderError when BACKUP/CANDIDATE or GM not ready;
 *  - ready === true holds iff role === 'GM' and a NoOp entry of the current term has committed (FR-M3-06, ADR-03);
 *  - assigns gap-free strictly increasing offsets starting at 1 with non-decreasing terms (role.term >= lastEntryTerm);
 *  - delivers every committed offset 1..N exactly once in strict order to every onCommitted handler
 *    (replaying already-committed entries on registration, re-entrant safe).
 */
export class FakeActionLog implements ActionLogPort {
  private readonly nodeId: NodeId;
  private readonly onHandlerError?: (error: unknown, entry: LogEntry) => void;
  private role: RoleInfo;
  private readonly committed: LogEntry[] = [];
  private appliedOffset = 0;
  private flushing = false;
  private readonly commitHandlers: Array<(entry: LogEntry) => void> = [];
  private readonly roleHandlers: Array<(info: RoleInfo) => void> = [];

  constructor(options: FakeActionLogOptions = {}) {
    this.nodeId = options.nodeId ?? 1;
    this.onHandlerError = options.onHandlerError;
    const init = options.initialRole ?? {};
    const role = init.role ?? 'GM';
    const term = init.term ?? 1;
    assertValidTerm(term, 0);
    if (role !== 'GM' && init.ready === true) {
      throw new RangeError('Only a GM node can be ready');
    }
    const leaderId =
      init.leaderId !== undefined ? init.leaderId : role === 'GM' ? this.nodeId : null;
    const startReady = role === 'GM' ? (init.ready ?? true) : false;

    this.role = { role, term, leaderId, ready: false };
    if (startReady) {
      this.appendAndDrain({ type: 'NoOp', payload: {} }, term);
      this.role = { ...this.role, ready: true };
    }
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

  /**
   * Registers a committed-entry listener. Immediately replays any already-committed entries
   * (offsets 1..lastApplied) in strict order so every handler sees a gap-free log starting at offset 1.
   */
  onCommitted(handler: (entry: LogEntry) => void): void {
    const replayEnd = this.appliedOffset;
    const errors: unknown[] = [];
    const prevFlushing = this.flushing;
    this.flushing = true;
    try {
      for (let i = 0; i < replayEnd; i += 1) {
        this.invokeHandler(handler, this.committed[i], errors);
      }
    } finally {
      this.flushing = prevFlushing;
    }

    this.commitHandlers.push(handler);
    if (!this.flushing) {
      this.drainApply(errors);
    }
    rethrowIfAny(errors);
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

  /**
   * Test helper: transitions node role/term/readiness matching Raft leadership rules.
   * Entering GM or advancing to a new term always starts with ready=false;
   * if next.ready === true is requested, transitions through ready=false -> commitNoOp() -> ready=true.
   */
  setRole(next: Partial<RoleInfo>): void {
    const minTerm = Math.max(this.role.term, this.lastEntryTerm());
    const term = next.term ?? this.role.term;
    assertValidTerm(term, minTerm);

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

    const enteredNewLeaderTerm = role === 'GM' && (this.role.role !== 'GM' || term > this.role.term);

    if (role !== 'GM') {
      this.role = { role, term, leaderId, ready: false };
      this.emitRoleChanged();
      return;
    }

    if (enteredNewLeaderTerm) {
      this.role = { role: 'GM', term, leaderId, ready: false };
      this.emitRoleChanged();
      if (next.ready === true) {
        this.commitNoOp();
      }
      return;
    }

    // Staying GM in the same term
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

  /**
   * Test helper: commits the current GM term's NoOp entry, delivers it via onCommitted,
   * then marks the GM ready and notifies onRoleChanged (FR-M3-06, ADR-03).
   * Idempotent if this term's NoOp has already committed.
   */
  commitNoOp(): LogEntry {
    if (this.role.role !== 'GM') {
      throw new NotLeaderError(this.role.leaderId, 'NOT_LEADER');
    }
    const existing = this.findTermNoOp(this.role.term);
    if (existing) {
      return structuredClone(existing);
    }

    const noOp = this.appendAndDrain({ type: 'NoOp', payload: {} }, this.role.term);
    this.role = { ...this.role, ready: true };
    this.emitRoleChanged();
    return structuredClone(noOp);
  }

  /**
   * Test helper: simulates a committed entry arriving via replication on any role (e.g. BACKUP).
   * Enforces non-decreasing entry terms and Raft's higher-term rule (FR-M3-05):
   * seeing term > currentTerm updates term, steps down to BACKUP (ready=false), and notifies onRoleChanged.
   */
  replicateCommitted(entry: ProposedEntry, term: number = this.role.term): LogEntry {
    assertValidTerm(term, this.lastEntryTerm());
    if (term > this.role.term) {
      const nextLeaderId = this.role.role === 'GM' ? null : this.role.leaderId;
      this.role = { role: 'BACKUP', term, leaderId: nextLeaderId, ready: false };
      this.emitRoleChanged();
    }
    return structuredClone(this.appendAndDrain(entry, term));
  }

  /** Test helper: returns a defensive copy of all committed log entries in offset order. */
  entries(): LogEntry[] {
    return this.committed.map((entry) => structuredClone(entry));
  }

  private lastEntryTerm(): number {
    return this.committed.length > 0 ? this.committed[this.committed.length - 1].term : 0;
  }

  private findTermNoOp(term: number): LogEntry | undefined {
    for (let i = this.committed.length - 1; i >= 0; i -= 1) {
      const entry = this.committed[i];
      if (entry.term < term) {
        return undefined;
      }
      if (entry.term === term && entry.type === 'NoOp') {
        return entry;
      }
    }
    return undefined;
  }

  private emitRoleChanged(): void {
    const snapshot = this.roleInfo();
    for (const handler of [...this.roleHandlers]) {
      handler(snapshot);
    }
  }

  private appendAndDrain(entry: ProposedEntry, term: number): LogEntry {
    const offset = this.committed.length + 1;
    const cloned = structuredClone(entry);
    const logEntry: LogEntry = { ...cloned, term, offset };
    this.committed.push(logEntry);
    const errors: unknown[] = [];
    this.drainApply(errors);
    rethrowIfAny(errors);
    return logEntry;
  }

  private drainApply(errors: unknown[]): void {
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    try {
      while (this.appliedOffset < this.committed.length) {
        const next = this.committed[this.appliedOffset];
        this.appliedOffset = next.offset;
        for (const handler of [...this.commitHandlers]) {
          this.invokeHandler(handler, next, errors);
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private invokeHandler(
    handler: (entry: LogEntry) => void,
    entry: LogEntry,
    errors: unknown[],
  ): void {
    try {
      handler(structuredClone(entry));
    } catch (error) {
      if (this.onHandlerError) {
        this.onHandlerError(error, structuredClone(entry));
      } else {
        errors.push(error);
      }
    }
  }
}

function assertValidTerm(term: number, minTerm: number): void {
  if (!Number.isSafeInteger(term) || term < minTerm) {
    throw new RangeError(`Term must be an integer >= ${minTerm}, got ${term}`);
  }
}

function rethrowIfAny(errors: unknown[]): void {
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Multiple onCommitted handlers failed');
  }
}
