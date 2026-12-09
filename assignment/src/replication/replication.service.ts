import type { ClusterConfig } from '../cluster/cluster-config';
import type { ConsensusModule } from '../cluster/consensus';
import type { MetaStore } from '../cluster/meta-store';
import type { QuorumTracker } from '../cluster/quorum-tracker';
import { NotLeaderError, type LogEntry, type ProposedEntry, type ProposeResult, type RoleInfo } from '../shared/ports/action-log.port';
import type { AppendEntriesArgs, AppendEntriesReply, NodeId } from '../shared/types/envelope';
import { computeBacktrackNextOffset, computeNewCommitOffset, findConflictPlan, findFirstOffsetOfTerm } from './log-matcher';
import type { LogStore } from './log-store';
import { ProposalWaiterQueue } from './proposal-waiters';

/** Maximum number of log entries sent in a single `AppendEntries` RPC. */
export const MAX_BATCH_ENTRIES = 50;

/** Minimal RPC stub contract needed by `ReplicationService` for `AppendEntries`. */
export interface ReplicationRpcStub {
  appendEntries(to: NodeId, args: AppendEntriesArgs, timeoutMs?: number): Promise<{ term: number; reply: AppendEntriesReply }>;
}

/** Interval timer abstraction for deterministic testing with fake timers. */
export interface IntervalScheduler {
  setInterval(cb: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** Dependencies required by `ReplicationService`. */
export type ReplicationDeps = {
  config: ClusterConfig;
  meta: MetaStore;
  log: LogStore;
  consensus: ConsensusModule;
  replicationStub: ReplicationRpcStub;
  quorumTracker?: QuorumTracker;
  scheduler?: IntervalScheduler;
};

/** Raft log replication service: GM NoOp init, batched AppendEntries, and backup 7-step matching. */
export class ReplicationService {
  private readonly config: ClusterConfig;
  private readonly meta: MetaStore;
  private readonly log: LogStore;
  private readonly consensus: ConsensusModule;
  private readonly replicationStub: ReplicationRpcStub;
  private readonly quorumTracker?: QuorumTracker;
  private readonly scheduler: IntervalScheduler;
  private readonly nextOffset = new Map<NodeId, number>();
  private readonly matchOffset = new Map<NodeId, number>();
  private readonly inFlightPeers = new Set<NodeId>();
  private readonly retryTimers = new Map<NodeId, ReturnType<typeof setTimeout>>();
  private readonly waiterQueue = new ProposalWaiterQueue();
  private readonly commitListeners: Array<(entry: LogEntry) => void> = [];
  private commitOffsetValue: number;
  private lastAppliedValue = 0;
  private activeLeaderTerm: number | null = null;
  private noOpOffset: number | null = null;
  private heartbeatHandle: unknown = null;
  private listenerRegistered = false;
  private running = false;
  private logMutex: Promise<void> = Promise.resolve();

  constructor(deps: ReplicationDeps) {
    this.config = deps.config;
    this.meta = deps.meta;
    this.log = deps.log;
    this.consensus = deps.consensus;
    this.replicationStub = deps.replicationStub;
    this.quorumTracker = deps.quorumTracker;
    this.scheduler = deps.scheduler ?? {
      setInterval: (cb, ms) => globalThis.setInterval(cb, ms),
      clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
    };
    this.commitOffsetValue = deps.meta.commitOffset;
  }

  /** Starts role subscription, replays persisted committed entries, and activates GM replication if already GM. */
  start(): void {
    this.running = true;
    this.commitOffsetValue = Math.max(this.commitOffsetValue, this.meta.commitOffset);
    if (!this.listenerRegistered) {
      this.listenerRegistered = true;
      this.consensus.onRoleChanged((info) => this.onRoleChanged(info));
    }
    this.applyCommitted();
    const current = this.consensus.roleInfo();
    if (current.role === 'GM') this.onRoleChanged(current);
  }

  /** Stops heartbeat/retry timers, rejects pending proposals, and clears active GM state. */
  stop(): void {
    this.running = false;
    this.resetLeaderState(this.consensus.roleInfo().leaderId);
  }

  /** Proposes a client entry on a ready GM and resolves once committed to a quorum. */
  async propose(entry: ProposedEntry): Promise<ProposeResult> {
    const info = this.consensus.roleInfo();
    if (!this.running || info.role !== 'GM') throw new NotLeaderError(info.leaderId, 'NOT_LEADER');
    if (!info.ready) throw new NotLeaderError(info.leaderId, 'NOT_READY');
    const waiter = await this.runLogOp(async () => {
      if (!this.isLeaderInTerm(info.term)) throw new NotLeaderError(this.consensus.roleInfo().leaderId, 'NOT_LEADER');
      const fullEntry: LogEntry = { ...entry, term: info.term, offset: this.log.lastOffset() + 1 };
      await this.log.append([fullEntry]);
      if (!this.isLeaderInTerm(info.term)) throw new NotLeaderError(this.consensus.roleInfo().leaderId, 'NOT_LEADER');
      const promise = new Promise<ProposeResult>((resolve, reject) => {
        this.waiterQueue.add({ offset: fullEntry.offset, term: fullEntry.term, resolve, reject });
      });
      await this.advanceCommit(info.term);
      return { promise };
    });
    void this.replicateNow();
    return waiter.promise;
  }

  /** Handles an incoming `AppendEntries` RPC serialized via `logMutex` (protocol §8.1). */
  handleAppendEntries(term: number, args: AppendEntriesArgs): Promise<AppendEntriesReply> {
    return this.runLogOp(async () => {
      if (term < this.consensus.currentTerm()) return { success: false, lastOffset: this.log.lastOffset() };
      if (!(await this.consensus.acknowledgeLeader(args.leaderId, term))) return { success: false, lastOffset: this.log.lastOffset() };
      if (args.prevOffset > this.log.lastOffset()) return { success: false, lastOffset: this.log.lastOffset(), conflictOffset: this.log.lastOffset() + 1 };
      if (args.prevOffset > 0 && this.log.termAt(args.prevOffset) !== args.prevTerm) {
        const conflictTerm = this.log.termAt(args.prevOffset);
        const conflictOffset = findFirstOffsetOfTerm(this.log, args.prevOffset, conflictTerm);
        return { success: false, lastOffset: this.log.lastOffset(), conflictTerm, conflictOffset };
      }
      const plan = findConflictPlan(this.log, args.entries);
      if (plan.truncateFrom !== null) {
        if (plan.truncateFrom <= this.commitOffsetValue) throw new Error('Cannot truncate committed log entry');
        await this.log.truncateFrom(plan.truncateFrom);
      }
      if (plan.toAppend.length > 0) await this.log.append(plan.toAppend);
      if (args.commitOffset > this.commitOffsetValue) {
        const lastMatched = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
        const nextCommit = Math.min(args.commitOffset, lastMatched, this.log.lastOffset());
        if (nextCommit > this.commitOffsetValue) {
          this.commitOffsetValue = nextCommit;
          await this.meta.save({ commitOffset: this.commitOffsetValue });
          this.applyCommitted();
        }
      }
      return { success: true, lastOffset: this.log.lastOffset() };
    });
  }

  /** Registers a listener invoked in contiguous offset order as entries commit. */
  onCommitted(handler: (entry: LogEntry) => void): void { this.commitListeners.push(handler); }

  /** Returns the highest known committed log offset. */
  commitOffset(): number { return this.commitOffsetValue; }

  /** Returns the highest log offset delivered to `onCommitted` listeners. */
  lastApplied(): number { return this.lastAppliedValue; }

  /** Sends one `AppendEntries` round to all peers when acting as GM. */
  async replicateNow(): Promise<void> {
    await this.logMutex;
    if (!this.running || this.activeLeaderTerm === null) return;
    await Promise.all(this.config.peers.map((peer) => this.replicateToPeer(peer.id)));
  }

  /** Returns a snapshot of per-peer `nextOffset` and `matchOffset` tracked by the GM. */
  peerProgress(): ReadonlyMap<NodeId, { nextOffset: number; matchOffset: number }> {
    return new Map(this.config.peers.map((p) => [
      p.id,
      { nextOffset: this.nextOffset.get(p.id) ?? this.log.lastOffset() + 1, matchOffset: this.matchOffset.get(p.id) ?? 0 },
    ]));
  }

  private onRoleChanged(info: RoleInfo): void {
    if (!this.running) return;
    if (info.role !== 'GM') {
      this.resetLeaderState(info.leaderId);
      return;
    }
    if (this.activeLeaderTerm === info.term) return;
    this.resetLeaderState(info.leaderId);
    this.activeLeaderTerm = info.term;
    const initNext = this.log.lastOffset() + 1;
    for (const peer of this.config.peers) {
      this.nextOffset.set(peer.id, initNext);
      this.matchOffset.set(peer.id, 0);
    }
    void this.runLogOp(async () => {
      if (!this.isLeaderInTerm(info.term)) return;
      const noOp: LogEntry<'NoOp'> = { term: info.term, offset: this.log.lastOffset() + 1, type: 'NoOp', payload: {} };
      await this.log.append([noOp]);
      if (!this.isLeaderInTerm(info.term)) return;
      this.noOpOffset = noOp.offset;
      await this.advanceCommit(info.term);
      this.startHeartbeat();
      void this.replicateNow();
    });
  }

  private async replicateToPeer(peerId: NodeId): Promise<void> {
    if (this.inFlightPeers.has(peerId)) return;
    const leaderTerm = this.activeLeaderTerm;
    if (leaderTerm === null || !this.isLeaderInTerm(leaderTerm)) return;
    this.inFlightPeers.add(peerId);
    this.clearRetryTimer(peerId);
    try {
      const next = this.nextOffset.get(peerId) ?? this.log.lastOffset() + 1;
      const prevOffset = Math.max(0, next - 1);
      // LogStore.slice(from, to) is inclusive on both ends (docs/04).
      const entries = this.log.slice(next, next + MAX_BATCH_ENTRIES - 1);
      const args: AppendEntriesArgs = {
        leaderId: this.config.self.id, prevTerm: this.log.termAt(prevOffset), prevOffset, entries, commitOffset: this.commitOffsetValue,
      };
      const res = await this.replicationStub.appendEntries(peerId, args);
      // TermGate already raised the term over RpcClient; this covers other stubs (applyHigherTerm never rewinds).
      if (res.term > this.consensus.currentTerm()) { await this.consensus.onHigherTerm(res.term); return; }
      if (!this.isLeaderInTerm(leaderTerm) || res.term !== leaderTerm) return;
      this.quorumTracker?.recordHeard(peerId);
      if (res.reply.success) {
        const acked = Math.min(res.reply.lastOffset, prevOffset + entries.length);
        this.matchOffset.set(peerId, Math.max(this.matchOffset.get(peerId) ?? 0, acked));
        this.nextOffset.set(peerId, acked + 1);
        await this.runLogOp(() => this.advanceCommit(leaderTerm));
      } else {
        const nextAfter = computeBacktrackNextOffset(this.log, next, res.reply);
        this.nextOffset.set(peerId, nextAfter);
        if (nextAfter < next && this.isLeaderInTerm(leaderTerm)) this.scheduleRetry(peerId, leaderTerm);
      }
    } catch {
      // Transient transport/timeout failures are retried on the next heartbeat.
    } finally {
      this.inFlightPeers.delete(peerId);
    }
  }

  private async advanceCommit(leaderTerm: number): Promise<void> {
    if (!this.isLeaderInTerm(leaderTerm)) return;
    const newCommit = computeNewCommitOffset(this.log, this.commitOffsetValue, leaderTerm, this.matchOffset.values(), this.config.quorum());
    if (newCommit > this.commitOffsetValue) {
      this.commitOffsetValue = newCommit;
      await this.meta.save({ commitOffset: this.commitOffsetValue });
      if (!this.isLeaderInTerm(leaderTerm)) return;
      this.applyCommitted();
      this.waiterQueue.resolveCommitted(this.commitOffsetValue, this.log);
    }
    if (this.noOpOffset !== null && this.commitOffsetValue >= this.noOpOffset) this.consensus.setReady(true);
  }

  private applyCommitted(): void {
    const target = Math.min(this.commitOffsetValue, this.log.lastOffset());
    while (this.lastAppliedValue < target) {
      const nextOffset = this.lastAppliedValue + 1;
      const entry = this.log.get(nextOffset);
      if (!entry) break;
      this.lastAppliedValue = nextOffset;
      for (const listener of this.commitListeners) listener(entry);
    }
  }

  private isLeaderInTerm(term: number): boolean {
    const cur = this.consensus.roleInfo();
    return this.running && this.activeLeaderTerm === term && cur.role === 'GM' && cur.term === term;
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    if (this.running && this.activeLeaderTerm !== null) {
      this.heartbeatHandle = this.scheduler.setInterval(() => void this.replicateNow(), this.config.heartbeatMs);
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatHandle !== null) { this.scheduler.clearInterval(this.heartbeatHandle); this.heartbeatHandle = null; }
  }

  private scheduleRetry(peerId: NodeId, leaderTerm: number): void {
    this.clearRetryTimer(peerId);
    this.retryTimers.set(peerId, globalThis.setTimeout(() => {
      this.retryTimers.delete(peerId);
      if (this.isLeaderInTerm(leaderTerm)) void this.replicateToPeer(peerId);
    }, 0));
  }

  private clearRetryTimer(peerId: NodeId): void {
    const handle = this.retryTimers.get(peerId);
    if (handle !== undefined) { globalThis.clearTimeout(handle); this.retryTimers.delete(peerId); }
  }

  private resetLeaderState(leaderId: NodeId | null): void {
    this.clearHeartbeat();
    for (const handle of this.retryTimers.values()) globalThis.clearTimeout(handle);
    this.retryTimers.clear();
    this.activeLeaderTerm = null;
    this.noOpOffset = null;
    this.waiterQueue.rejectAll(leaderId, 'NOT_LEADER');
  }

  private runLogOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.logMutex.then(fn);
    // Keep logMutex settled so one failed operation does not block subsequent RPCs.
    this.logMutex = run.then(() => undefined, () => undefined);
    return run;
  }
}
