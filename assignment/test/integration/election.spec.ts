import { ClusterConfig, type RawClusterConfig } from '../../src/cluster/cluster-config';
import { ConsensusModule } from '../../src/cluster/consensus';
import { ElectionTimer } from '../../src/cluster/election-timer';
import { MetaStore, type FsOps as MetaFsOps } from '../../src/cluster/meta-store';
import { QuorumTracker } from '../../src/cluster/quorum-tracker';
import { LogStore, type FsOps as LogFsOps } from '../../src/replication/log-store';
import type { RoleInfo } from '../../src/shared/ports/action-log.port';
import type { LogicalClock } from '../../src/shared/ports/clock.port';
import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  NodeId,
  RequestVoteArgs,
  RequestVoteReply,
} from '../../src/shared/types/envelope';
import { createSeededRng } from '../../src/transport/fault-injector';
import { InMemoryNetwork, InMemoryTransport } from '../../src/transport/in-memory-transport';
import { RequestIds, RpcClient, RpcServer, TermGate } from '../../src/transport/rpc';
import { ElectionStub, ReplicationStub } from '../../src/transport/stubs';

const NODE_IDS: NodeId[] = [1, 2, 3, 4, 5];

function makeClusterConfig(selfId: NodeId): ClusterConfig {
  const raw: RawClusterConfig = {
    heartbeatMs: 300,
    electionTimeoutMs: [1500, 3000],
    rpcTimeoutMs: 500,
    phaseDeadlineMs: { NIGHT: 30000, DAY: 60000 },
    nodes: NODE_IDS.map((id) => ({
      id,
      host: `n${id}`,
      wsPort: 3000 + id,
      rpcPort: 4000 + id,
      adminPort: 5000 + id,
    })),
  };
  return ClusterConfig.fromObject(raw, selfId);
}

function createMemoryFsOps(): MetaFsOps & LogFsOps {
  const files = new Map<string, string>();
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

interface TestNode {
  id: NodeId;
  config: ClusterConfig;
  meta: MetaStore;
  log: LogStore;
  transport: InMemoryTransport;
  rpcClient: RpcClient;
  rpcServer: RpcServer;
  quorumTracker: QuorumTracker;
  timer: ElectionTimer;
  consensus: ConsensusModule;
  stopHeartbeat: () => void;
}

interface TestCluster {
  network: InMemoryNetwork;
  nodes: TestNode[];
  gmByTerm: Map<number, Set<NodeId>>;
  startAll: () => Promise<void>;
  stopAll: () => Promise<void>;
  assertElectionSafety: () => void;
  getGms: () => TestNode[];
  isConverged: () => boolean;
}

async function createTestCluster(seed: number, autoStartTimers = true): Promise<TestCluster> {
  const network = new InMemoryNetwork(seed);
  const gmByTerm = new Map<number, Set<NodeId>>();
  const nodes: TestNode[] = [];

  for (const id of NODE_IDS) {
    const config = makeClusterConfig(id);
    const fsOps = createMemoryFsOps();
    const meta = new MetaStore(`/mem/n${id}`, fsOps);
    await meta.load();
    const log = new LogStore(`/mem/n${id}`, fsOps);
    await log.load();

    const clock = new MemoryLogicalClock();
    const transport = new InMemoryTransport(id, network);
    let consensus!: ConsensusModule;

    // One TermGate and one RequestIds for replies (client) and requests (server), as startCore wires them.
    const termGate = new TermGate({
      currentTerm: () => consensus.currentTerm(),
      onHigherTerm: async (term) => {
        await consensus.onHigherTerm(term);
      },
    });
    const requestIds = new RequestIds(id);
    const rpcClient = new RpcClient({ selfId: id, transport, clock, termGate, requestIds });
    const rpcServer = new RpcServer({ selfId: id, transport, clock, termGate, requestIds });

    const electionStub = new ElectionStub(rpcClient, config.rpcTimeoutMs);
    const replicationStub = new ReplicationStub(rpcClient, config.rpcTimeoutMs);
    const quorumTracker = new QuorumTracker(
      config.peers.map((p) => p.id),
      () => Date.now(),
    );
    const timer = new ElectionTimer({
      minMs: config.electionTimeoutMs[0],
      maxMs: config.electionTimeoutMs[1],
      rng: createSeededRng(seed * 131 + id),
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

    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    const stopHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const sendHeartbeat = (leaderTerm: number) => {
      if (consensus.roleInfo().role !== 'GM' || consensus.currentTerm() !== leaderTerm) {
        return;
      }
      const args: AppendEntriesArgs = {
        leaderId: id,
        prevTerm: log.lastTerm(),
        prevOffset: log.lastOffset(),
        entries: [],
        commitOffset: 0,
      };
      for (const peer of config.peers) {
        replicationStub
          .appendEntries(peer.id, args)
          .then((res) => {
            if (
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
        let gms = gmByTerm.get(info.term);
        if (!gms) {
          gms = new Set<NodeId>();
          gmByTerm.set(info.term, gms);
        }
        gms.add(id);

        stopHeartbeat();
        sendHeartbeat(info.term);
        heartbeatTimer = setInterval(() => sendHeartbeat(info.term), config.heartbeatMs);
      } else {
        stopHeartbeat();
      }
    });

    nodes.push({
      id,
      config,
      meta,
      log,
      transport,
      rpcClient,
      rpcServer,
      quorumTracker,
      timer,
      consensus,
      stopHeartbeat,
    });
  }

  const assertElectionSafety = () => {
    for (const [term, gms] of gmByTerm.entries()) {
      if (gms.size > 1) {
        throw new Error(`Election safety violated in term ${term}: GMs=${[...gms].join(',')}`);
      }
    }
  };

  const getGms = () => nodes.filter((n) => n.consensus.roleInfo().role === 'GM');

  const isConverged = () => {
    const gms = getGms();
    if (gms.length !== 1) return false;
    const gm = gms[0];
    const term = gm.consensus.currentTerm();
    return nodes.every((n) => {
      const info = n.consensus.roleInfo();
      return info.term === term && info.leaderId === gm.id && (n.id === gm.id || info.role === 'BACKUP');
    });
  };

  return {
    network,
    nodes,
    gmByTerm,
    async startAll() {
      for (const n of nodes) {
        await n.transport.start();
      }
      if (autoStartTimers) {
        for (const n of nodes) {
          n.consensus.start();
        }
      }
    },
    async stopAll() {
      for (const n of nodes) {
        n.stopHeartbeat();
        n.consensus.stop();
        n.rpcClient.close();
        await n.transport.stop();
      }
      network.stopAll();
    },
    assertElectionSafety,
    getGms,
    isConverged,
  };
}

describe('Cluster Leader Election Integration Tests (CT-01, CT-03, CT-05)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('CT-01-01 elects at most 1 GM per term and converges to 1 GM with uniform term across 1000 seeds', async () => {
    jest.useFakeTimers();

    for (let seed = 1; seed <= 1000; seed += 1) {
      jest.setSystemTime(10_000);
      const cluster = await createTestCluster(seed);
      await cluster.startAll();

      let converged = false;
      for (let elapsed = 0; elapsed < 5000; elapsed += 100) {
        await jest.advanceTimersByTimeAsync(100);
        cluster.assertElectionSafety();
        if (cluster.isConverged()) {
          converged = true;
          break;
        }
      }

      const gms = cluster.getGms();
      const terms = cluster.nodes.map((n) => n.consensus.currentTerm());
      await cluster.stopAll();

      expect(converged).toBe(true);
      expect(gms).toHaveLength(1);
      expect(new Set(terms).size).toBe(1);
      expect(terms[0]).toBeGreaterThanOrEqual(1);
    }
  }, 30_000);

  it('CT-03-01 simultaneous candidates in the same term never produce 2 GMs and resolve to 1 GM', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    const cluster = await createTestCluster(77);
    cluster.network.setDelay(10);
    await cluster.startAll();

    // Trigger two nodes to start elections concurrently in term 1.
    const p1 = cluster.nodes[0].consensus.onElectionTimeout();
    const p2 = cluster.nodes[1].consensus.onElectionTimeout();

    for (let elapsed = 0; elapsed < 5000; elapsed += 50) {
      await jest.advanceTimersByTimeAsync(50);
      cluster.assertElectionSafety();
      expect(cluster.getGms().length).toBeLessThanOrEqual(1);
      if (cluster.isConverged()) {
        break;
      }
    }

    await Promise.all([p1, p2]);
    cluster.assertElectionSafety();
    expect(cluster.isConverged()).toBe(true);
    expect(cluster.getGms()).toHaveLength(1);

    await cluster.stopAll();
  });

  it('CT-05-01 3-2 partition keeps GM in majority, minority cannot win, and heal converges safely without split-brain', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    const cluster = await createTestCluster(505);
    await cluster.startAll();

    for (let elapsed = 0; elapsed < 5000; elapsed += 100) {
      await jest.advanceTimersByTimeAsync(100);
      cluster.assertElectionSafety();
      if (cluster.isConverged()) break;
    }
    expect(cluster.isConverged()).toBe(true);

    const initialGm = cluster.getGms()[0];
    const initialGmTerm = initialGm.consensus.currentTerm();
    const others = cluster.nodes.filter((n) => n.id !== initialGm.id);
    const majorityNodes = [initialGm, others[0], others[1]];
    const minorityNodes = [others[2], others[3]];

    cluster.network.partition([
      majorityNodes.map((n) => n.id),
      minorityNodes.map((n) => n.id),
    ]);

    // Advance 10s under partition: majority GM holds leadership; minority terms climb without winning.
    for (let elapsed = 0; elapsed < 10_000; elapsed += 100) {
      await jest.advanceTimersByTimeAsync(100);
      cluster.assertElectionSafety();
      expect(initialGm.consensus.roleInfo().role).toBe('GM');
      for (const m of minorityNodes) {
        expect(m.consensus.roleInfo().role).not.toBe('GM');
      }
    }

    expect(initialGm.consensus.currentTerm()).toBe(initialGmTerm);
    for (const m of minorityNodes) {
      expect(m.consensus.currentTerm()).toBeGreaterThan(initialGmTerm);
    }

    // Heal partition and verify cluster converges cleanly with at most 1 GM per term.
    cluster.network.heal();
    for (let elapsed = 0; elapsed < 5000; elapsed += 100) {
      await jest.advanceTimersByTimeAsync(100);
      cluster.assertElectionSafety();
      if (cluster.isConverged()) break;
    }

    cluster.assertElectionSafety();
    expect(cluster.isConverged()).toBe(true);
    expect(cluster.getGms()).toHaveLength(1);

    await cluster.stopAll();
  });
});
