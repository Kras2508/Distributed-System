import type { MetaStore } from './meta-store';
import type { ElectionTimer } from './election-timer';
import type { LogStore } from '../replication/log-store';
import type { Role } from '../shared/types/status';
import type { NodeId, RequestVoteArgs, RequestVoteReply } from '../shared/types/envelope';
import type { RoleInfo } from '../shared/ports/action-log.port';

/** Dependencies required by `ConsensusModule`. */
export type ConsensusDeps = {
  meta: MetaStore;
  log: LogStore;
  timer: ElectionTimer;
};

/**
 * Returns true when a candidate's log `(candidateTerm, candidateOffset)` is at least
 * as up-to-date as the local log `(myTerm, myOffset)` (Raft §5.4.1).
 */
export function isLogAtLeastAsUpToDate(
  candidateTerm: number,
  candidateOffset: number,
  myTerm: number,
  myOffset: number,
): boolean {
  return candidateTerm > myTerm || (candidateTerm === myTerm && candidateOffset >= myOffset);
}

/**
 * Core Raft election and term-rule state machine (`RequestVote` handling and higher-term step-down).
 */
export class ConsensusModule {
  private readonly meta: MetaStore;
  private readonly log: LogStore;
  private readonly timer: ElectionTimer;

  private currentRole: Role = 'BACKUP';
  private currentLeaderId: NodeId | null = null;
  private isReady = false;
  private readonly roleListeners: Array<(info: RoleInfo) => void> = [];
  private voteMutex: Promise<void> = Promise.resolve();

  constructor(deps: ConsensusDeps) {
    this.meta = deps.meta;
    this.log = deps.log;
    this.timer = deps.timer;
  }

  /** Returns a snapshot of the node's current role, term, leader, and readiness. */
  roleInfo(): RoleInfo {
    return {
      role: this.currentRole,
      term: this.meta.currentTerm,
      leaderId: this.currentLeaderId,
      ready: this.isReady,
    };
  }

  /** Returns the node's current persisted Raft term. */
  currentTerm(): number {
    return this.meta.currentTerm;
  }

  /** Registers a listener invoked whenever role or term state transitions occur. */
  onRoleChanged(handler: (info: RoleInfo) => void): void {
    this.roleListeners.push(handler);
  }

  /**
   * Advances to `term` and steps down to `BACKUP` if `term > currentTerm`.
   * Serialized via `voteMutex` and persisted before updating in-memory role state.
   */
  onHigherTerm(term: number): Promise<boolean> {
    return this.runSerialized(() => this.applyHigherTerm(term));
  }

  /**
   * Handles an incoming `RequestVote` RPC serialized via `voteMutex` so concurrent
   * requests in the same term cannot race and grant multiple votes.
   */
  handleRequestVote(
    term: number,
    args: RequestVoteArgs,
  ): Promise<{ term: number; reply: RequestVoteReply }> {
    return this.runSerialized(async () => {
      if (term < this.meta.currentTerm) {
        return { term: this.meta.currentTerm, reply: { granted: false } };
      }

      if (term > this.meta.currentTerm) {
        await this.applyHigherTerm(term);
      }

      const canVote = this.meta.votedFor === null || this.meta.votedFor === args.candidateId;
      const logOk = isLogAtLeastAsUpToDate(
        args.lastLogTerm,
        args.lastLogOffset,
        this.log.lastTerm(),
        this.log.lastOffset(),
      );

      if (canVote && logOk) {
        await this.meta.save({ currentTerm: this.meta.currentTerm, votedFor: args.candidateId });
        if (this.timer.isRunning()) {
          this.timer.reset();
        }
        return { term: this.meta.currentTerm, reply: { granted: true } };
      }

      return { term: this.meta.currentTerm, reply: { granted: false } };
    });
  }

  /**
   * Persists the higher term (votedFor cleared) and steps down to BACKUP. The election timer is not
   * touched here: it keeps running in every role (a GM also uses it for check-quorum, QB-05c/d),
   * so a demoted node still times out and can stand for election again.
   */
  private async applyHigherTerm(term: number): Promise<boolean> {
    if (term <= this.meta.currentTerm) {
      return false;
    }
    await this.meta.save({ currentTerm: term, votedFor: null });
    this.currentRole = 'BACKUP';
    this.currentLeaderId = null;
    this.isReady = false;
    this.emitRoleChanged();
    return true;
  }

  private emitRoleChanged(): void {
    const info = this.roleInfo();
    for (const listener of this.roleListeners) {
      listener(info);
    }
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.voteMutex.then(fn);
    // Keep voteMutex settled so one failed operation does not deadlock subsequent RPCs.
    this.voteMutex = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
