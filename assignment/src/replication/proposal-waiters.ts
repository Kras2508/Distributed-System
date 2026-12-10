import { NotLeaderError, type ProposeResult } from '../shared/ports/action-log.port';
import type { NodeId } from '../shared/types/envelope';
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
