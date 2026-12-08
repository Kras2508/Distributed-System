import type { MetaStore } from './meta-store';
import type { ClusterConfig } from './cluster-config';
import type { ElectionTimer } from './election-timer';
import type { QuorumTracker } from './quorum-tracker';
import type { LogStore } from '../replication/log-store';
import type { Role } from '../shared/types/status';
import type { NodeId, RequestVoteArgs, RequestVoteReply } from '../shared/types/envelope';
import type { RoleInfo } from '../shared/ports/action-log.port';

/** Minimal RPC stub contract needed by `ConsensusModule` to request votes. */
export interface ElectionRpcStub {
  requestVote(to: NodeId, args: RequestVoteArgs, timeoutMs?: number): Promise<{ term: number; reply: RequestVoteReply }>;
}

/** Dependencies required by `ConsensusModule`. */
export type ConsensusDeps = {
  config: ClusterConfig;
  meta: MetaStore;
  log: LogStore;
  timer: ElectionTimer;
  electionStub?: ElectionRpcStub;
  quorumTracker?: QuorumTracker;
  now?: () => number;
};

/** Returns true when `(candidateTerm, candidateOffset)` is at least as up-to-date as `(myTerm, myOffset)` (Raft §5.4.1). */
export function isLogAtLeastAsUpToDate(candidateTerm: number, candidateOffset: number, myTerm: number, myOffset: number): boolean {
  return candidateTerm > myTerm || (candidateTerm === myTerm && candidateOffset >= myOffset);
}

/** Core Raft election, check-quorum, and term-rule state machine. */
export class ConsensusModule {
  private readonly config: ClusterConfig;
  private readonly meta: MetaStore;
  private readonly log: LogStore;
  private readonly timer: ElectionTimer;
  private readonly electionStub?: ElectionRpcStub;
  private readonly quorumTracker?: QuorumTracker;
  private readonly now: () => number;

  private currentRole: Role = 'BACKUP';
  private currentLeaderId: NodeId | null = null;
  private isReady = false;
  private started = false;
  private stopped = false;
  /** Bumped by every granted vote and leader contact; a timeout fired at an older epoch is stale. */
  private contactEpoch = 0;
  private quorumWindowMs: number;
  private readonly roleListeners: Array<(info: RoleInfo) => void> = [];
  private voteMutex: Promise<void> = Promise.resolve();

  constructor(deps: ConsensusDeps) {
    this.config = deps.config;
    this.meta = deps.meta;
    this.log = deps.log;
    this.timer = deps.timer;
    this.electionStub = deps.electionStub;
    this.quorumTracker = deps.quorumTracker;
    this.now = deps.now ?? (() => Date.now());
    this.quorumWindowMs = deps.config.electionTimeoutMs[1];
  }

  /** Starts the election timer and enables election / check-quorum timeout handling. */
  start(): void {
    this.started = true;
    this.stopped = false;
    this.timer.start(() => void this.onElectionTimeout(this.contactEpoch));
    this.quorumWindowMs = this.timer.currentTimeoutMs() ?? this.config.electionTimeoutMs[1];
  }

  /** Stops the election timer and suppresses further election timeouts. */
  stop(): void {
    this.stopped = true;
    this.timer.stop();
  }

  /** Returns a snapshot of the node's current role, term, leader, and readiness. */
  roleInfo(): RoleInfo {
    return { role: this.currentRole, term: this.meta.currentTerm, leaderId: this.currentLeaderId, ready: this.isReady };
  }

  /** Returns the node's current persisted Raft term. */
  currentTerm(): number {
    return this.meta.currentTerm;
  }

  /** Registers a listener invoked whenever role or term state transitions occur. */
  onRoleChanged(handler: (info: RoleInfo) => void): void {
    this.roleListeners.push(handler);
  }

  /** Advances to `term` and steps down to `BACKUP` if `term > currentTerm` (serialized & persisted). */
  onHigherTerm(term: number): Promise<boolean> {
    return this.runSerialized(() => this.applyHigherTerm(term));
  }

  /** Handles an incoming `RequestVote` RPC serialized via `voteMutex`. */
  handleRequestVote(term: number, args: RequestVoteArgs): Promise<{ term: number; reply: RequestVoteReply }> {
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
        this.noteContact();
        return { term: this.meta.currentTerm, reply: { granted: true } };
      }
      return { term: this.meta.currentTerm, reply: { granted: false } };
    });
  }

  /** Election timeout: check-quorum as GM, else stand. Stale (only re-arms) if contact came after `firedAt`. */
  async onElectionTimeout(firedAt: number = this.contactEpoch): Promise<void> {
    const campaign = await this.runSerialized(async () => {
      if (this.stopped) return null;
      if (firedAt !== this.contactEpoch) {
        this.resetTimerTrackingWindow();
        return null;
      }
      if (this.currentRole === 'GM') {
        const windowMs = this.quorumWindowMs || this.config.electionTimeoutMs[1];
        if (this.quorumTracker && !this.quorumTracker.hasQuorum(this.config.quorum(), windowMs)) {
          this.stepDown();
        } else if (!this.stopped) {
          this.resetTimerTrackingWindow();
        }
        return null;
      }

      const electionTerm = this.meta.currentTerm + 1;
      await this.meta.save({ currentTerm: electionTerm, votedFor: this.config.self.id });
      if (this.stopped || this.meta.currentTerm !== electionTerm) return null;

      this.currentRole = 'CANDIDATE';
      this.currentLeaderId = null;
      this.isReady = false;
      this.resetTimerTrackingWindow();
      this.emitRoleChanged();

      if (1 >= this.config.quorum()) {
        this.becomeLeader(electionTerm);
        return null;
      }
      return {
        electionTerm,
        args: {
          candidateId: this.config.self.id,
          lastLogTerm: this.log.lastTerm(),
          lastLogOffset: this.log.lastOffset(),
        } satisfies RequestVoteArgs,
      };
    });

    if (campaign && this.electionStub) {
      await this.collectVotes(campaign.electionTerm, campaign.args);
    }
  }

  /** Acknowledges a valid GM (`AppendEntries`) for `term`, stepping down candidates and updating `leaderId`. */
  acknowledgeLeader(leaderId: NodeId, term: number): Promise<boolean> {
    return this.runSerialized(async () => {
      if (term < this.meta.currentTerm) return false;
      if (term > this.meta.currentTerm) await this.applyHigherTerm(term);

      const prevRole = this.currentRole;
      const prevLeader = this.currentLeaderId;
      if (this.currentRole === 'CANDIDATE') this.currentRole = 'BACKUP';
      this.currentLeaderId = leaderId;

      this.noteContact();
      if (prevRole !== this.currentRole || prevLeader !== this.currentLeaderId) this.emitRoleChanged();
      return true;
    });
  }

  /** Updates GM readiness once the NoOp entry of the current term has committed. */
  setReady(ready: boolean): void {
    if (this.currentRole === 'GM' && this.isReady !== ready) {
      this.isReady = ready;
      this.emitRoleChanged();
    }
  }

  private async collectVotes(electionTerm: number, args: RequestVoteArgs): Promise<void> {
    const stub = this.electionStub;
    if (!stub || this.config.peers.length === 0) return;

    const votesGranted = new Set<NodeId>([this.config.self.id]);
    const quorum = this.config.quorum();

    await new Promise<void>((resolve) => {
      let settled = false;
      let remaining = this.config.peers.length;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      for (const peer of this.config.peers) {
        stub.requestVote(peer.id, args).then(async (res) => {
          if (res.term > this.meta.currentTerm) {
            await this.onHigherTerm(res.term);
            finish();
            return;
          }
          if (
            !this.stopped &&
            this.currentRole === 'CANDIDATE' &&
            this.meta.currentTerm === electionTerm &&
            res.term === electionTerm &&
            res.reply.granted
          ) {
            votesGranted.add(peer.id);
            if (votesGranted.size >= quorum) {
              await this.runSerialized(async () => this.becomeLeader(electionTerm));
              finish();
            }
          }
        }).catch(() => undefined).finally(() => {
          if (--remaining === 0) finish();
        });
      }
    });
  }

  private becomeLeader(electionTerm: number): void {
    if (this.stopped || this.currentRole !== 'CANDIDATE' || this.meta.currentTerm !== electionTerm) return;
    this.currentRole = 'GM';
    this.currentLeaderId = this.config.self.id;
    this.isReady = false;
    this.quorumTracker?.reset(this.now());
    this.resetTimerTrackingWindow();
    this.emitRoleChanged();
  }

  private stepDown(resetTimer = true): void {
    this.currentRole = 'BACKUP';
    this.currentLeaderId = null;
    this.isReady = false;
    if (resetTimer && !this.stopped) this.resetTimerTrackingWindow();
    this.emitRoleChanged();
  }

  /** Re-arms the election timer; a no-op before start() (the timer has no callback yet) and after stop(). */
  private resetTimerTrackingWindow(): void {
    if (!this.started || this.stopped) return;
    this.timer.reset();
    this.quorumWindowMs = this.timer.currentTimeoutMs() ?? this.config.electionTimeoutMs[1];
  }

  /** A granted vote or a GM's AppendEntries: re-arms the timer and makes any already-fired timeout stale. */
  private noteContact(): void {
    this.contactEpoch += 1;
    this.resetTimerTrackingWindow();
  }

  /**
   * Steps down to BACKUP and persists the higher term (votedFor cleared). The role drops in RAM before
   * the await: MetaStore exposes the new term as soon as the file is renamed (before fsyncDir), so
   * roleInfo() never reports GM/ready at a term this node did not win. One onRoleChanged fires after the
   * save, carrying the new term. The election timer is not touched: it keeps running in every role
   * (a GM also uses it for check-quorum), so a demoted node still times out and can stand again.
   */
  private async applyHigherTerm(term: number): Promise<boolean> {
    if (term <= this.meta.currentTerm) return false;
    this.currentRole = 'BACKUP';
    this.currentLeaderId = null;
    this.isReady = false;
    await this.meta.save({ currentTerm: term, votedFor: null });
    this.emitRoleChanged();
    return true;
  }

  private emitRoleChanged(): void {
    const info = this.roleInfo();
    for (const listener of this.roleListeners) listener(info);
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.voteMutex.then(fn);
    // Keep voteMutex settled so one failed operation does not deadlock subsequent RPCs.
    this.voteMutex = run.then(() => undefined, () => undefined);
    return run;
  }
}
