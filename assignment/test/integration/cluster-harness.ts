import type { App } from '../../src/bootstrap/app';
import type { Core } from '../../src/bootstrap/core';
import { ClusterConfig, type RawClusterConfig } from '../../src/cluster/cluster-config';
import { ConsensusModule } from '../../src/cluster/consensus';
import { ElectionTimer } from '../../src/cluster/election-timer';
import { MetaStore, type FsOps as MetaFsOps } from '../../src/cluster/meta-store';
import { QuorumTracker } from '../../src/cluster/quorum-tracker';
import { LogStore, type FsOps as LogFsOps } from '../../src/replication/log-store';
import {
  NotLeaderError,
  type ActionLogPort,
  type LogEntry,
  type ProposedEntry,
  type ProposeResult,
  type RoleInfo,
} from '../../src/shared/ports/action-log.port';
import type { LogicalClock } from '../../src/shared/ports/clock.port';
import type { SnapshotData, SnapshotPort } from '../../src/shared/ports/hooks.port';
import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  NodeId,
  RequestVoteArgs,
  RequestVoteReply,
} from '../../src/shared/types/envelope';
import type { NodeStatus } from '../../src/shared/types/status';
import { createSeededRng, FaultInjector } from '../../src/transport/fault-injector';
import { InMemoryNetwork, InMemoryTransport } from '../../src/transport/in-memory-transport';
import { RequestIds, RpcClient, RpcServer, TermGate } from '../../src/transport/rpc';
import { ElectionStub, ForwardStub, ReplicationStub } from '../../src/transport/stubs';

/** Configuration options for {@link ClusterHarness}. */
export interface ClusterHarnessOptions {
  /** Number of cluster nodes (default `5`, IDs `1..n`). */
  n?: number;
  /** Deterministic PRNG seed for network & election timers (default `1`). */
  seed?: number;
  /** Optional factory creating a game {@link App} per node ID. */
  makeApp?: (nodeId: NodeId) => App;
}

/** Public view of a node managed by {@link ClusterHarness}. */
export interface HarnessNode {
  id: NodeId;
  alive: boolean;
  consensus: ConsensusModule;
  log: LogStore;
  meta: MetaStore;
  quorumTracker: QuorumTracker;
  transport: InMemoryTransport;
  faultInjector: FaultInjector;
  rpcClient: RpcClient;
  rpcServer: RpcServer;
  actionLog: ActionLogPort;
  app?: App;
}

interface InternalNode extends HarnessNode {
  core: Core;
  stopHeartbeat: () => void;
  stopApp: () => Promise<void>;
}

const DEFAULT_NODE_COUNT = 5;
const DEFAULT_SEED = 1;
const HEARTBEAT_MS = 300;
const ELECTION_TIMEOUT_MS: [number, number] = [1500, 3000];
const RPC_TIMEOUT_MS = 500;
const ADVANCE_STEP_MS = 50;
const MICROTASK_TICKS_PER_STEP = 6;

function createMemoryFsOps(files: Map<string, string>): MetaFsOps & LogFsOps {
  return {
    async mkdir() {
      return undefined;
    },
    async readFile(filePath: string) {
      const content = files.get(filePath);
      if (content === undefined) {
        const err = new Error(`ENOENT: ${filePath}`) as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return content;
    },
    async open(filePath: string, flags: string) {
      let buffer = '';
      return {
        async writeFile(data: string) {
          buffer += data;
        },
        async sync() {
          return undefined;
        },
        async close() {
          if (flags === 'a') {
            files.set(filePath, (files.get(filePath) ?? '') + buffer);
          } else {
            files.set(filePath, buffer);
          }
        },
      };
    },
    async rename(oldPath: string, newPath: string) {
      const content = files.get(oldPath) ?? '';
      files.set(newPath, content);
      files.delete(oldPath);
    },
    async fsyncDir() {
      return undefined;
    },
  };
}

class MemoryLogicalClock implements LogicalClock {
  private value = 0;

  tick(): number {
    this.value += 1;
    return this.value;
  }

  onReceive(remote: number): number {
    this.value = Math.max(this.value, remote) + 1;
    return this.value;
  }

  now(): number {
    return this.value;
  }
}

function makeClusterConfig(nodeIds: NodeId[], selfId: NodeId): ClusterConfig {
  const raw: RawClusterConfig = {
    heartbeatMs: HEARTBEAT_MS,
    electionTimeoutMs: ELECTION_TIMEOUT_MS,
    rpcTimeoutMs: RPC_TIMEOUT_MS,
    phaseDeadlineMs: { NIGHT: 30_000, DAY: 60_000 },
    nodes: nodeIds.map((id) => ({
      id,
      host: `n${id}`,
      wsPort: 3000 + id,
      rpcPort: 4000 + id,
      adminPort: 5000 + id,
    })),
  };
  return ClusterConfig.fromObject(raw, selfId);
}

/**
 * Deterministic in-memory Raft cluster harness for integration tests.
 * Supports simulated time advancement, node crash/restart with durable in-memory storage,
 * network partitions/drops/delays, and invariant verification.
 */
export class ClusterHarness {
  private readonly nodeIds: NodeId[];
  private readonly seed: number;
  private readonly makeApp?: (nodeId: NodeId) => App;
  private readonly network: InMemoryNetwork;
  private readonly nodeDisks = new Map<NodeId, Map<string, string>>();
  private readonly nodeSnapshots = new Map<NodeId, SnapshotData | null>();
  private readonly restartCounts = new Map<NodeId, number>();
  private readonly nodesById = new Map<NodeId, InternalNode>();
  private readonly leadersByTerm = new Map<number, Set<NodeId>>();
  private readonly pendingAppStops: Array<Promise<void>> = [];
  private started = false;

  constructor(opts: ClusterHarnessOptions = {}) {
    const n = opts.n ?? DEFAULT_NODE_COUNT;
    if (!Number.isInteger(n) || n < 1) {
      throw new RangeError(`ClusterHarness n must be a positive integer, got ${n}`);
    }
    this.seed = opts.seed ?? DEFAULT_SEED;
    this.makeApp = opts.makeApp;
    this.nodeIds = Array.from({ length: n }, (_, idx) => idx + 1);
    this.network = new InMemoryNetwork(this.seed);

    for (const id of this.nodeIds) {
      this.nodeDisks.set(id, new Map<string, string>());
      this.nodeSnapshots.set(id, null);
      this.restartCounts.set(id, 0);
      this.nodesById.set(id, this.buildNode(id));
    }
  }

  /** Loads persisted node state, starts transports/apps, and starts consensus timers. */
  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    for (const entry of this.nodesById.values()) {
      await entry.meta.load();
      await entry.log.load();
      await entry.transport.start();
      entry.alive = true;
      if (entry.app) {
        await entry.app.attach(entry.core);
      }
    }
    this.started = true;
    for (const entry of this.nodesById.values()) {
      entry.consensus.start();
    }
  }

  /** Stops all timers, RPC clients, transports, network deliveries, and attached apps. */
  async stop(): Promise<void> {
    this.started = false;
    for (const entry of this.nodesById.values()) {
      entry.stopHeartbeat();
      entry.consensus.stop();
      entry.rpcClient.close();
      await entry.transport.stop();
      this.network.unregister(entry.id);
      entry.alive = false;
      await entry.stopApp();
    }
    if (this.pendingAppStops.length > 0) {
      await Promise.all(this.pendingAppStops.splice(0, this.pendingAppStops.length));
    }
    this.network.stopAll();
  }

  /** Advances Jest fake timers in small increments and flushes microtasks so async chains settle. */
  async advance(ms: number): Promise<void> {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`advance(ms) requires a finite non-negative number, got ${ms}`);
    }
    if (ms === 0) {
      await this.flushMicrotasks();
      return;
    }
    let remaining = ms;
    while (remaining > 0) {
      const step = Math.min(ADVANCE_STEP_MS, remaining);
      await jest.advanceTimersByTimeAsync(step);
      await this.flushMicrotasks();
      remaining -= step;
    }
  }

  /** Advances simulated time until a live node becomes `'GM'`, or throws on timeout. */
  async waitForLeader(timeoutMs = 10_000): Promise<HarnessNode> {
    const existing = this.leader();
    if (existing) {
      return existing;
    }
    for (let elapsed = 0; elapsed < timeoutMs; elapsed += ADVANCE_STEP_MS) {
      const step = Math.min(ADVANCE_STEP_MS, timeoutMs - elapsed);
      await this.advance(step);
      const gm = this.leader();
      if (gm) {
        return gm;
      }
    }
    throw new Error(`Timed out waiting for leader after ${timeoutMs}ms`);
  }

  /** Returns the harness node for `id`, throwing if `id` is not part of the cluster. */
  node(id: NodeId): HarnessNode {
    const entry = this.nodesById.get(id);
    if (!entry) {
      throw new Error(`Unknown node id: ${id}`);
    }
    return entry;
  }

  /** Returns the live `'GM'` node (preferring highest term if transiently split), or `null`. */
  leader(): HarnessNode | null {
    let best: InternalNode | null = null;
    for (const entry of this.nodesById.values()) {
      if (!entry.alive) {
        continue;
      }
      const info = entry.consensus.roleInfo();
      if (info.role === 'GM') {
        if (!best || info.term > best.consensus.roleInfo().term) {
          best = entry;
        }
      }
    }
    return best;
  }

  /**
   * Simulates a crash stop on `id` while preserving its in-memory disk files for {@link restart}.
   * Resolves once the transport has stopped, so a following restart() never races its shutdown.
   */
  async kill(id: NodeId): Promise<void> {
    const entry = this.getInternalNode(id);
    if (!entry.alive) {
      return;
    }
    entry.alive = false;
    entry.stopHeartbeat();
    entry.consensus.stop();
    entry.rpcClient.close();
    this.network.unregister(id);
    if (entry.app) {
      this.pendingAppStops.push(entry.stopApp().catch(() => undefined));
    }
    await entry.transport.stop();
  }

  /** Rebuilds and restarts `id` from its persisted in-memory `FsOps` store in `BACKUP` role. */
  async restart(id: NodeId): Promise<void> {
    const existing = this.getInternalNode(id);
    if (existing.alive) {
      await this.kill(id);
    }

    const nextRestart = (this.restartCounts.get(id) ?? 0) + 1;
    this.restartCounts.set(id, nextRestart);

    const rebuilt = this.buildNode(id, nextRestart);
    await rebuilt.meta.load();
    await rebuilt.log.load();
    await rebuilt.transport.start();
    rebuilt.alive = true;

    // Mutate the existing object in place so previously retained node(id) references stay valid.
    Object.assign(existing, rebuilt);

    if (existing.app) {
      await existing.app.attach(existing.core);
    }
    if (this.started) {
      existing.consensus.start();
    }
  }

  /** Partitions the cluster into isolated node groups. */
  partition(groups: NodeId[][]): void {
    this.network.partition(groups);
  }

  /** Clears all network partitions, drops, delays, and per-node fault injectors. */
  heal(): void {
    this.network.heal();
  }

  /** Sets the network-wide random message drop percentage in `[0, 100]`. */
  setDrop(pct: number): void {
    this.network.setDrop(pct);
  }

  /** Sets the network-wide base message delivery delay in milliseconds. */
  setDelay(ms: number): void {
    this.network.setDelay(ms);
  }

  /** Verifies Election Safety and Log Matching invariants across all nodes. */
  assertInvariants(): void {
    for (const [term, leaders] of this.leadersByTerm.entries()) {
      if (leaders.size > 1) {
        throw new Error(
          `Election Safety violated in term ${term}: leaders=[${[...leaders].join(', ')}]`,
        );
      }
    }

    const allNodes = [...this.nodesById.values()];
    for (let i = 0; i < allNodes.length; i += 1) {
      for (let j = i + 1; j < allNodes.length; j += 1) {
        const a = allNodes[i];
        const b = allNodes[j];
        const maxOffset = Math.min(a.log.lastOffset(), b.log.lastOffset());
        for (let k = maxOffset; k >= 1; k -= 1) {
          const entryA = a.log.get(k);
          const entryB = b.log.get(k);
          if (!entryA || !entryB) {
            throw new Error(
              `Log Matching violated: missing entry at offset ${k} on node ${a.id} or ${b.id}`,
            );
          }
          if (entryA.term === entryB.term) {
            for (let m = 1; m <= k; m += 1) {
              const prefixA = a.log.get(m);
              const prefixB = b.log.get(m);
              if (
                !prefixA ||
                !prefixB ||
                prefixA.term !== prefixB.term ||
                prefixA.offset !== prefixB.offset ||
                prefixA.type !== prefixB.type
              ) {
                throw new Error(
                  `Log Matching violated between node ${a.id} and node ${b.id} at offset ${m} (matched term ${entryA.term} at offset ${k})`,
                );
              }
            }
            break;
          }
        }
      }
    }
  }

  private getInternalNode(id: NodeId): InternalNode {
    const entry = this.nodesById.get(id);
    if (!entry) {
      throw new Error(`Unknown node id: ${id}`);
    }
    return entry;
  }

  private async flushMicrotasks(): Promise<void> {
    for (let i = 0; i < MICROTASK_TICKS_PER_STEP; i += 1) {
      await Promise.resolve();
    }
  }

  private buildNode(id: NodeId, restartGeneration = 0): InternalNode {
    const config = makeClusterConfig(this.nodeIds, id);
    const disk = this.nodeDisks.get(id)!;
    const fsOps = createMemoryFsOps(disk);
    const dataDir = `/mem/n${id}`;
    const meta = new MetaStore(dataDir, fsOps);
    const log = new LogStore(dataDir, fsOps);
    const clock = new MemoryLogicalClock();
    const faultInjector = new FaultInjector({
      selfId: id,
      seed: this.seed * 197 + id + restartGeneration * 997,
      now: () => Date.now(),
    });
    const transport = new InMemoryTransport(id, this.network, faultInjector);

    let consensus!: ConsensusModule;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let appStopped = false;

    // One TermGate and one RequestIds per node, shared by client (replies) and server (requests), as startCore wires them.
    const termGate = new TermGate({
      currentTerm: () => consensus.currentTerm(),
      onHigherTerm: async (term) => {
        await consensus.onHigherTerm(term);
      },
    });
    const requestIds = new RequestIds(id, `g${restartGeneration}`);
    const rpcClient = new RpcClient({ selfId: id, transport, clock, termGate, requestIds });
    const rpcServer = new RpcServer({ selfId: id, transport, clock, termGate, requestIds });

    const electionStub = new ElectionStub(rpcClient, config.rpcTimeoutMs);
    const replicationStub = new ReplicationStub(rpcClient, config.rpcTimeoutMs);
    const forwardStub = new ForwardStub(rpcClient);
    const quorumTracker = new QuorumTracker(
      config.peers.map((p) => p.id),
      () => Date.now(),
    );
    const timer = new ElectionTimer({
      minMs: config.electionTimeoutMs[0],
      maxMs: config.electionTimeoutMs[1],
      rng: createSeededRng(this.seed * 131 + id + restartGeneration * 997),
    });

    consensus = new ConsensusModule({
      config,
      meta,
      log,
      timer,
      electionStub,
      quorumTracker,
      now: () => Date.now(),
    });

    rpcServer.register<RequestVoteArgs, RequestVoteReply>('RequestVote', (_from, env) =>
      consensus.handleRequestVote(env.term, env.payload).then((res) => res.reply),
    );

    rpcServer.register<AppendEntriesArgs, AppendEntriesReply>('AppendEntries', async (_from, env) => {
      const accepted = await consensus.acknowledgeLeader(env.payload.leaderId, env.term);
      return { success: accepted, lastOffset: log.lastOffset() };
    });

    const commitListeners: Array<(entry: LogEntry) => void> = [];
    const actionLog: ActionLogPort = {
      propose: async (_entry: ProposedEntry): Promise<ProposeResult> => {
        const info = consensus.roleInfo();
        if (info.role !== 'GM') {
          throw new NotLeaderError(info.leaderId, 'NOT_LEADER');
        }
        if (!info.ready) {
          throw new NotLeaderError(info.leaderId, 'NOT_READY');
        }
        throw new Error('ActionLogPort.propose requires QB-07 ReplicationService');
      },
      onCommitted: (handler) => {
        commitListeners.push(handler);
      },
      onRoleChanged: (handler) => {
        consensus.onRoleChanged(handler);
      },
      lastApplied: () => meta.commitOffset,
      roleInfo: () => consensus.roleInfo(),
    };

    // restart() copies a rebuilt node into the object kept in nodesById, so liveness is read from there; the
    // rpcClient check makes the closures of an earlier incarnation of this node report not-live.
    const isLive = (): boolean => {
      const current = this.nodesById.get(id);
      return current !== undefined && current.rpcClient === rpcClient && current.alive;
    };

    const stopHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const sendHeartbeat = (leaderTerm: number) => {
      if (!isLive() || consensus.roleInfo().role !== 'GM' || consensus.currentTerm() !== leaderTerm) {
        return;
      }
      const args: AppendEntriesArgs = {
        leaderId: id,
        prevTerm: log.lastTerm(),
        prevOffset: log.lastOffset(),
        entries: [],
        commitOffset: meta.commitOffset,
      };
      for (const peer of config.peers) {
        replicationStub
          .appendEntries(peer.id, args)
          .then((res) => {
            if (
              isLive() &&
              res.reply.success &&
              consensus.roleInfo().role === 'GM' &&
              consensus.currentTerm() === leaderTerm
            ) {
              quorumTracker.recordHeard(peer.id);
            }
          })
          .catch(() => undefined);
      }
    };

    consensus.onRoleChanged((info: RoleInfo) => {
      if (info.role === 'GM') {
        let leaders = this.leadersByTerm.get(info.term);
        if (!leaders) {
          leaders = new Set<NodeId>();
          this.leadersByTerm.set(info.term, leaders);
        }
        leaders.add(id);

        stopHeartbeat();
        sendHeartbeat(info.term);
        heartbeatTimer = setInterval(() => sendHeartbeat(info.term), config.heartbeatMs);
      } else {
        stopHeartbeat();
      }
    });

    const app = this.makeApp?.(id);
    const snapshots: SnapshotPort = {
      save: async (snapshot) => {
        this.nodeSnapshots.set(id, snapshot);
      },
      load: async () => this.nodeSnapshots.get(id) ?? null,
    };
    const core: Core = {
      actionLog,
      snapshots,
      faults: faultInjector,
      forward: forwardStub,
      peers: config.peers.map((p) => p.id),
      status: (): NodeStatus => {
        const info = consensus.roleInfo();
        return {
          nodeId: id,
          role: info.role,
          term: info.term,
          leaderId: info.leaderId,
          ready: info.ready,
          lastOffset: log.lastOffset(),
          commitOffset: meta.commitOffset,
          lastApplied: actionLog.lastApplied(),
          stateHash: app ? app.hooks.stateHash() : '',
          lamport: clock.now(),
          peers: quorumTracker.peerStatuses(config.electionTimeoutMs[1]),
        };
      },
      stop: async () => undefined,
    };

    const stopApp = async () => {
      if (app && !appStopped) {
        appStopped = true;
        await app.stop();
      }
    };

    const nodeRef: InternalNode = {
      id,
      alive: false,
      consensus,
      log,
      meta,
      quorumTracker,
      transport,
      faultInjector,
      rpcClient,
      rpcServer,
      actionLog,
      app,
      core,
      stopHeartbeat,
      stopApp,
    };

    return nodeRef;
  }
}
