import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { App } from '../../src/bootstrap/app';
import type { Core } from '../../src/bootstrap/core';
import { ClusterConfig, type RawClusterConfig } from '../../src/cluster/cluster-config';
import { ConsensusModule } from '../../src/cluster/consensus';
import { ElectionTimer } from '../../src/cluster/election-timer';
import { MetaStore, type FsOps as MetaFsOps } from '../../src/cluster/meta-store';
import { QuorumTracker } from '../../src/cluster/quorum-tracker';
import { canonicalJson } from '../../src/game/hash';
import { ForwardHandler } from '../../src/replication/forward.handler';
import { LogStore, type FsOps as LogFsOps } from '../../src/replication/log-store';
import { RaftActionLog } from '../../src/replication/raft-action-log';
import { ReplicationService } from '../../src/replication/replication.service';
import { NotLeaderError, type ActionLogPort, type LogEntry, type ProposedEntry, type RoleInfo } from '../../src/shared/ports/action-log.port';
import type { LogicalClock } from '../../src/shared/ports/clock.port';
import type { SnapshotData, SnapshotPort } from '../../src/shared/ports/hooks.port';
import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  ForwardArgs,
  ForwardReply,
  NodeId,
  RequestVoteArgs,
  RequestVoteReply,
  WhoIsGMReply,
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
  /** RPC timeout of every node (default: config/cluster.json); must exceed the round trip when testing with setDelay(). */
  rpcTimeoutMs?: number;
  /** Run {@link ClusterHarness.assertInvariants} after every simulated step of `advance()` (docs/10: "after each tick"). */
  checkEveryStep?: boolean;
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
  replication: ReplicationService;
  /** The real RaftActionLog: propose() on the ready GM resolves once the entry is committed. */
  actionLog: ActionLogPort;
  /** Every entry this node delivered through actionLog.onCommitted, in order (for log/apply checks). */
  committed: LogEntry[];
  /** `/status` of this node; without an app, `stateHash` is a sha256 chain over the applied entries. */
  status(): NodeStatus;
  app?: App;
}

interface InternalNode extends HarnessNode {
  core: Core;
  stopApp: () => Promise<void>;
}

const DEFAULT_NODE_COUNT = 5;
const DEFAULT_SEED = 1;
/** Timing comes from the deployed config, so harness tests check the cluster that actually runs (docs/03 §3.5). */
const DEPLOYED = JSON.parse(readFileSync(join(__dirname, '../../config/cluster.json'), 'utf8')) as RawClusterConfig;
const HEARTBEAT_MS = DEPLOYED.heartbeatMs;
const ELECTION_TIMEOUT_MS = DEPLOYED.electionTimeoutMs;
const RPC_TIMEOUT_MS = DEPLOYED.rpcTimeoutMs;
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

function makeClusterConfig(nodeIds: NodeId[], selfId: NodeId, rpcTimeoutMs = RPC_TIMEOUT_MS): ClusterConfig {
  const raw: RawClusterConfig = {
    heartbeatMs: HEARTBEAT_MS,
    electionTimeoutMs: ELECTION_TIMEOUT_MS,
    rpcTimeoutMs,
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
  private readonly checkEveryStep: boolean;
  private readonly rpcTimeoutMs: number;
  private started = false;

  constructor(opts: ClusterHarnessOptions = {}) {
    const n = opts.n ?? DEFAULT_NODE_COUNT;
    if (!Number.isInteger(n) || n < 1) {
      throw new RangeError(`ClusterHarness n must be a positive integer, got ${n}`);
    }
    this.seed = opts.seed ?? DEFAULT_SEED;
    this.makeApp = opts.makeApp;
    this.checkEveryStep = opts.checkEveryStep ?? false;
    this.rpcTimeoutMs = opts.rpcTimeoutMs ?? RPC_TIMEOUT_MS;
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
      entry.replication.start();
      entry.consensus.start();
    }
  }

  /** Stops all timers, RPC clients, transports, network deliveries, and attached apps. */
  async stop(): Promise<void> {
    this.started = false;
    for (const entry of this.nodesById.values()) {
      entry.replication.stop();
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
      if (this.checkEveryStep) this.assertInvariants();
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

  /** Node ids that became GM in each term so far (for "who may ever win" checks). */
  leadersByTermSnapshot(): Map<number, NodeId[]> {
    return new Map([...this.leadersByTerm].map(([term, ids]) => [term, [...ids].sort((a, b) => a - b)]));
  }

  /**
   * Proposes on whichever node is the ready GM and advances simulated time until the entry commits. A GM lost
   * mid-way (drops, partition) rejects with NotLeaderError: then retry at the next GM, as a gateway does.
   * Under heavy drops elections can take several rounds (one AppendEntries in flight per peer, so a lost one
   * delays that peer's heartbeats by rpcTimeoutMs), hence the generous wait for a GM.
   */
  async proposeCommitted(entry: ProposedEntry, attempts = 20): Promise<number> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const gm = await this.waitForLeader(30_000);
      if (!gm.consensus.roleInfo().ready) {
        await this.advance(100);
        continue;
      }
      let outcome: { offset: number } | Error | undefined;
      gm.actionLog.propose(entry).then(
        (res) => (outcome = res),
        (err: Error) => (outcome = err),
      );
      for (let waited = 0; outcome === undefined && waited < 5000; waited += ADVANCE_STEP_MS) await this.advance(ADVANCE_STEP_MS);
      if (outcome !== undefined && !(outcome instanceof Error)) return outcome.offset;
      if (outcome !== undefined && !(outcome instanceof NotLeaderError)) throw outcome;
    }
    throw new Error('entry never committed');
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
    entry.replication.stop();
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
      existing.replication.start();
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

  /** Verifies the 4 invariants of docs/10: Election Safety, Log Matching, State Machine Safety, State Hash. */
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

    this.assertStateMachineSafety(allNodes);
    this.assertStateHashes(allNodes.filter((n) => n.alive));
  }

  /** Invariant 3: every node applies offsets 1, 2, 3, … once each, and any two nodes applied the same entry at each offset. */
  private assertStateMachineSafety(nodes: InternalNode[]): void {
    for (const node of nodes) {
      node.committed.forEach((entry, idx) => {
        if (entry.offset !== idx + 1) {
          throw new Error(`State Machine Safety violated: node ${node.id} applied offset ${entry.offset} as its #${idx + 1} entry`);
        }
      });
    }
    // Same term, type, requestId AND payload (key order ignored): same requestId with other content must not pass.
    const key = (e: LogEntry) => `${e.term}/${e.type}/${e.requestId ?? ''}/${canonicalJson(e.payload)}`;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const [a, b] = [nodes[i], nodes[j]];
        const upTo = Math.min(a.committed.length, b.committed.length);
        for (let k = 0; k < upTo; k += 1) {
          if (key(a.committed[k]) !== key(b.committed[k])) {
            throw new Error(
              `State Machine Safety violated at offset ${k + 1}: node ${a.id} applied ${key(a.committed[k])}, node ${b.id} applied ${key(b.committed[k])}`,
            );
          }
        }
      }
    }
  }

  /** Invariant 4: live nodes that have applied up to the same offset report the same stateHash. */
  private assertStateHashes(live: InternalNode[]): void {
    const byApplied = new Map<number, { id: NodeId; hash: string }>();
    for (const node of live) {
      const { lastApplied, stateHash } = node.core.status();
      const first = byApplied.get(lastApplied);
      if (!first) {
        byApplied.set(lastApplied, { id: node.id, hash: stateHash });
      } else if (first.hash !== stateHash) {
        throw new Error(
          `State Hash violated at lastApplied ${lastApplied}: node ${first.id} has ${first.hash}, node ${node.id} has ${stateHash}`,
        );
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
    const config = makeClusterConfig(this.nodeIds, id, this.rpcTimeoutMs);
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

    const replication = new ReplicationService({ config, meta, log, consensus, replicationStub, quorumTracker });
    const actionLog = new RaftActionLog({
      consensus,
      replication,
      log,
      onHandlerError: (err) => {
        throw err; // a failing commit handler is a test failure, not something to log and skip
      },
    });
    const committed: LogEntry[] = [];
    let chainHash = '';
    actionLog.onCommitted((entry) => {
      committed.push(entry);
      const fields = [entry.offset, entry.term, entry.type, entry.requestId ?? null, entry.payload];
      chainHash = crypto.createHash('sha256').update(chainHash + JSON.stringify(fields)).digest('hex');
    });
    const app = this.makeApp?.(id);
    const forwardHandler = new ForwardHandler({
      actionLog,
      lookupProcessed: (requestId) => app?.hooks.lookupProcessed(requestId),
    });

    // Every request type has a handler, as in startCore (docs/08 §8.1).
    rpcServer.register<RequestVoteArgs, RequestVoteReply>('RequestVote', (_from, env) =>
      consensus.handleRequestVote(env.term, env.payload).then((res) => res.reply),
    );
    rpcServer.register<AppendEntriesArgs, AppendEntriesReply>('AppendEntries', (_from, env) =>
      replication.handleAppendEntries(env.term, env.payload),
    );
    rpcServer.register<ForwardArgs, ForwardReply>('Forward', (_from, env) => forwardHandler.handleForward(env.payload));
    rpcServer.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({
      leaderId: consensus.roleInfo().leaderId,
      term: consensus.currentTerm(),
    }));

    consensus.onRoleChanged((info: RoleInfo) => {
      if (info.role === 'GM') {
        let leaders = this.leadersByTerm.get(info.term);
        if (!leaders) {
          leaders = new Set<NodeId>();
          this.leadersByTerm.set(info.term, leaders);
        }
        leaders.add(id);
      }
    });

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
          commitOffset: replication.commitOffset(),
          lastApplied: replication.lastApplied(),
          stateHash: app ? app.hooks.stateHash() : chainHash,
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
      replication,
      actionLog,
      committed,
      status: () => core.status(),
      app,
      core,
      stopApp,
    };

    return nodeRef;
  }
}
