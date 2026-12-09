import type { LogEntry } from '../shared/ports/action-log.port';
import type { AppendEntriesReply } from '../shared/types/envelope';
import type { LogStore } from './log-store';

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
