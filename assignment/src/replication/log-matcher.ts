import { NotLeaderError, type LogEntry, type ProposeResult } from '../shared/ports/action-log.port';
import type { AppendEntriesReply, NodeId } from '../shared/types/envelope';
import type { LogStore } from './log-store';

/** Pending `propose()` waiter awaiting quorum commit in `term`. */
export interface PendingProposal {
  offset: number;
  term: number;
  resolve: (result: ProposeResult) => void;
  reject: (err: Error) => void;
}

/** Tracks in-flight client proposals waiting for quorum commit or leadership loss. */
export class ProposalWaiterQueue {
  private waiters: PendingProposal[] = [];

  /** Registers a pending proposal waiter. */
  add(waiter: PendingProposal): void {
    this.waiters.push(waiter);
  }

  /** Resolves waiters committed with matching term, or rejects overwritten entries. */
  resolveCommitted(commitOffset: number, log: LogStore): void {
    const remaining: PendingProposal[] = [];
    for (const waiter of this.waiters) {
      if (waiter.offset <= commitOffset) {
        if (log.termAt(waiter.offset) === waiter.term) {
          waiter.resolve({ offset: waiter.offset, term: waiter.term });
        } else {
          waiter.reject(new NotLeaderError(null, 'NOT_LEADER'));
        }
      } else {
        remaining.push(waiter);
      }
    }
    this.waiters = remaining;
  }

  /** Rejects all pending waiters (e.g. on step-down or service stop) and clears the queue. */
  rejectAll(leaderId: NodeId | null, reason: 'NOT_LEADER' | 'NOT_READY'): void {
    const pending = this.waiters;
    this.waiters = [];
    for (const waiter of pending) {
      waiter.reject(new NotLeaderError(leaderId, reason));
    }
  }
}

/** Result of comparing incoming leader entries against a follower's local log. */
export interface ConflictPlan {
  truncateFrom: number | null;
  toAppend: LogEntry[];
}

/**
 * Scans backwards from `startOffset` while the preceding entry shares `term`,
 * returning the first offset in that contiguous term run (at least `1`).
 */
export function findFirstOffsetOfTerm(log: LogStore, startOffset: number, term: number): number {
  let k = Math.max(1, startOffset);
  while (k > 1 && log.termAt(k - 1) === term) {
    k -= 1;
  }
  return k;
}

/**
 * Scans backwards from `log.lastOffset()` for the last entry carrying `term`.
 * Returns `0` if no entry in `log` has `term`.
 */
export function findLastOffsetOfTerm(log: LogStore, term: number): number {
  for (let k = log.lastOffset(); k >= 1; k -= 1) {
    if (log.termAt(k) === term) {
      return k;
    }
  }
  return 0;
}

/**
 * Walks `incoming` entries to determine where (if anywhere) the follower log
 * conflicts and which suffix of `incoming` must be appended (Raft §5.3).
 */
export function findConflictPlan(log: LogStore, incoming: LogEntry[]): ConflictPlan {
  const last = log.lastOffset();
  for (let i = 0; i < incoming.length; i += 1) {
    const entry = incoming[i];
    if (entry.offset <= last) {
      if (log.termAt(entry.offset) !== entry.term) {
        return { truncateFrom: entry.offset, toAppend: incoming.slice(i) };
      }
      continue;
    }
    return { truncateFrom: null, toAppend: incoming.slice(i) };
  }
  return { truncateFrom: null, toAppend: [] };
}

/**
 * Computes the next `nextOffset` to probe after a rejected `AppendEntries` reply
 * using `conflictTerm` / `conflictOffset` fast-backtrack hints.
 */
export function computeBacktrackNextOffset(
  log: LogStore,
  currentNext: number,
  reply: AppendEntriesReply,
): number {
  if (reply.conflictTerm !== undefined) {
    const last = findLastOffsetOfTerm(log, reply.conflictTerm);
    if (last > 0) {
      return Math.max(1, last + 1);
    }
  }
  if (reply.conflictOffset !== undefined) {
    return Math.max(1, reply.conflictOffset);
  }
  return Math.max(1, currentNext - 1);
}

/**
 * Computes the highest commit offset replicated to a quorum in `currentTerm`
 * (Raft §5.4.2 / Figure 8: never commits entries from older terms directly by counting).
 */
export function computeNewCommitOffset(
  log: LogStore,
  currentCommit: number,
  currentTerm: number,
  matchOffsets: Iterable<number>,
  quorum: number,
): number {
  const matches = [...matchOffsets];
  for (let k = log.lastOffset(); k > currentCommit; k -= 1) {
    if (log.termAt(k) !== currentTerm) {
      continue;
    }
    let count = 1;
    for (const match of matches) {
      if (match >= k) {
        count += 1;
      }
    }
    if (count >= quorum) {
      return k;
    }
  }
  return currentCommit;
}
