import { ClusterConfig, type RawClusterConfig } from '../../src/cluster/cluster-config';
import { ConsensusModule } from '../../src/cluster/consensus';
import { ElectionTimer } from '../../src/cluster/election-timer';
import { MetaStore, type FsOps as MetaFsOps } from '../../src/cluster/meta-store';
import { QuorumTracker } from '../../src/cluster/quorum-tracker';
import { LogStore, type FsOps as LogFsOps } from '../../src/replication/log-store';
import { ReplicationService } from '../../src/replication/replication.service';
import type { LogEntry, RoleInfo } from '../../src/shared/ports/action-log.port';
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
      files.set(newPath, files.get(oldPath) ?? '');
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
  alive: boolean;
  meta: MetaStore;
  log: LogStore;
  transport: InMemoryTransport;
  rpcClient: RpcClient;
  consensus: ConsensusModule;
  replication: ReplicationService;
  applied: LogEntry[];
}

async function createReplicationCluster(seed: number) {
  const network = new InMemoryNetwork(seed);
  const gmByTerm = new Map<number, Set<NodeId>>();
  const nodes: TestNode[] = [];

  for (const id of NODE_IDS) {
    const config = makeClusterConfig(id);
    const fsOps = createMemoryFsOps();
    const meta = new MetaStore(`/mem/ct02/n${id}`, fsOps);
    await meta.load();
    const log = new LogStore(`/mem/ct02/n${id}`, fsOps);
    await log.load();

    const clock = new MemoryLogicalClock();
    const transport = new InMemoryTransport(id, network);
    let consensus!: ConsensusModule;

    // One TermGate and one RequestIds per node, shared by client (replies) and server (requests), as startCore wires them.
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
    const quorumTracker = new QuorumTracker(config.peers.map((p) => p.id), () => Date.now());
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

    const replication = new ReplicationService({
      config,
      meta,
      log,
      consensus,
      replicationStub,
      quorumTracker,
    });

    const applied: LogEntry[] = [];
    replication.onCommitted((entry) => applied.push(entry));

    rpcServer.register<RequestVoteArgs, RequestVoteReply>('RequestVote', (_from, env) =>
      consensus.handleRequestVote(env.term, env.payload).then((res) => res.reply),
    );
    rpcServer.register<AppendEntriesArgs, AppendEntriesReply>('AppendEntries', (_from, env) =>
      replication.handleAppendEntries(env.term, env.payload),
    );

    consensus.onRoleChanged((info: RoleInfo) => {
      if (info.role === 'GM') {
        let gms = gmByTerm.get(info.term);
        if (!gms) {
          gms = new Set<NodeId>();
          gmByTerm.set(info.term, gms);
        }
        gms.add(id);
      }
    });

    nodes.push({ id, alive: true, meta, log, transport, rpcClient, consensus, replication, applied });
  }

  const assertInvariants = () => {
    for (const [term, gms] of gmByTerm.entries()) {
      if (gms.size > 1) {
        throw new Error(`Election safety violated in term ${term}: GMs=${[...gms].join(',')}`);
      }
    }
    const live = nodes.filter((n) => n.alive);
    const minCommit = Math.min(...live.map((n) => n.replication.commitOffset()));
    for (let k = 1; k <= minCommit; k += 1) {
      const ref = live[0].log.get(k);
      for (const n of live.slice(1)) {
        expect(n.log.get(k)).toEqual(ref);
      }
    }
  };

  const liveNodes = () => nodes.filter((n) => n.alive);
  const liveGms = () => liveNodes().filter((n) => n.consensus.roleInfo().role === 'GM');

  const isLiveConvergedAndReady = () => {
    const gms = liveGms();
    if (gms.length !== 1) return false;
    const gm = gms[0];
    if (!gm.consensus.roleInfo().ready) return false;
    const term = gm.consensus.currentTerm();
    return liveNodes().every((n) => {
      const info = n.consensus.roleInfo();
      return info.term === term && info.leaderId === gm.id && (n.id === gm.id || info.role === 'BACKUP');
    });
  };

  return {
    nodes,
    liveNodes,
    liveGms,
    assertInvariants,
    isLiveConvergedAndReady,
    async startAll() {
      for (const n of nodes) {
        await n.transport.start();
        n.replication.start();
      }
      for (const n of nodes) {
        n.consensus.start();
      }
    },
    async killNode(node: TestNode) {
      node.alive = false;
      node.replication.stop();
      node.consensus.stop();
      node.rpcClient.close();
      await node.transport.stop();
    },
    async stopAll() {
      for (const n of nodes) {
        n.replication.stop();
        n.consensus.stop();
        n.rpcClient.close();
        await n.transport.stop();
      }
      network.stopAll();
    },
  };
}

describe('Cluster Replication Integration Tests (CT-02)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('CT-02-01 kills GM after committing NoOp and entries, elects new GM in <= 5000ms, and preserves committed log', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    const cluster = await createReplicationCluster(202);
    await cluster.startAll();

    // Step 1: Elect initial GM and commit its NoOp entry.
    let initialReady = false;
    for (let elapsed = 0; elapsed < 5000; elapsed += 100) {
      await jest.advanceTimersByTimeAsync(100);
      cluster.assertInvariants();
      if (cluster.isLiveConvergedAndReady()) {
        initialReady = true;
        break;
      }
    }
    expect(initialReady).toBe(true);

    const initialGm = cluster.liveGms()[0];
    const initialTerm = initialGm.consensus.currentTerm();
    const baseOffset = initialGm.log.lastOffset();
    expect(baseOffset).toBeGreaterThanOrEqual(1);
    expect(initialGm.log.get(baseOffset)?.type).toBe('NoOp');
    expect(initialGm.replication.commitOffset()).toBe(baseOffset);

    // Step 2: Append sample entries on initial GM and replicate across quorum until committed.
    const sampleEntries: LogEntry[] = [
      {
        offset: baseOffset + 1,
        term: initialTerm,
        type: 'PlayerJoined',
        requestId: 'join-1',
        clientId: 'c1',
        clientSeq: 1,
        payload: { playerId: 'p1', name: 'Alice', tokenHash: 'h1' },
      },
      {
        offset: baseOffset + 2,
        term: initialTerm,
        type: 'PlayerJoined',
        requestId: 'join-2',
        clientId: 'c2',
        clientSeq: 1,
        payload: { playerId: 'p2', name: 'Bob', tokenHash: 'h2' },
      },
      {
        offset: baseOffset + 3,
        term: initialTerm,
        type: 'CastVote',
        requestId: 'vote-1',
        clientId: 'c1',
        clientSeq: 2,
        payload: { targetId: 'p2' },
      },
    ];
    await initialGm.log.append(sampleEntries);
    const repPromise = initialGm.replication.replicateNow();
    await jest.advanceTimersByTimeAsync(600);
    await repPromise;
    cluster.assertInvariants();

    const expectedCommit = baseOffset + sampleEntries.length;
    expect(initialGm.replication.commitOffset()).toBe(expectedCommit);
    const committedSnapshot = initialGm.log.slice(1, expectedCommit);
    expect(committedSnapshot).toHaveLength(expectedCommit);

    // Step 3: Kill the GM and verify a new GM is elected and ready within <= 5,000ms simulated time.
    await cluster.killNode(initialGm);

    let failoverMs = -1;
    for (let elapsed = 100; elapsed <= 5000; elapsed += 100) {
      await jest.advanceTimersByTimeAsync(100);
      cluster.assertInvariants();
      if (cluster.isLiveConvergedAndReady()) {
        failoverMs = elapsed;
        break;
      }
    }

    expect(failoverMs).toBeGreaterThan(0);
    expect(failoverMs).toBeLessThanOrEqual(5000);

    const newGm = cluster.liveGms()[0];
    expect(newGm.id).not.toBe(initialGm.id);
    expect(newGm.consensus.currentTerm()).toBeGreaterThan(initialTerm);

    // Step 4: Verify all previously committed entries survive intact across all live nodes.
    // Give one heartbeat for all backups to catch up to newGm's commitOffset (including new NoOp).
    await jest.advanceTimersByTimeAsync(600);
    cluster.assertInvariants();

    for (const node of cluster.liveNodes()) {
      expect(node.replication.commitOffset()).toBeGreaterThanOrEqual(expectedCommit);
      expect(node.replication.lastApplied()).toBeGreaterThanOrEqual(expectedCommit);
      expect(node.log.slice(1, expectedCommit)).toEqual(committedSnapshot);
      expect(node.applied.slice(0, expectedCommit)).toEqual(committedSnapshot);
    }

    await cluster.stopAll();
  });
});
