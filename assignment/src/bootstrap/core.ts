/**
 * Composition root của lõi cụm — owner: Qbao (QB-07, QB-08).
 * Chỉ file trong src/bootstrap/ và src/main.ts được `new` các lớp hạ tầng cụ thể
 * (TcpTransport, LogStore, MetaStore, RaftActionLog, ...). Kiểm bởi test/architecture.
 */
import type { Logger } from 'pino';
import { LamportClock } from '../clock/lamport';
import { createNodeLogger } from '../clock/logger';
import { ClusterConfig } from '../cluster/cluster-config';
import { ConsensusModule } from '../cluster/consensus';
import { ElectionTimer } from '../cluster/election-timer';
import { MetaStore } from '../cluster/meta-store';
import { QuorumTracker } from '../cluster/quorum-tracker';
import { ForwardHandler } from '../replication/forward.handler';
import { LogStore } from '../replication/log-store';
import { RaftActionLog } from '../replication/raft-action-log';
import { ReplicationService } from '../replication/replication.service';
import { SnapshotStore } from '../replication/snapshot-store';
import type { ActionLogPort } from '../shared/ports/action-log.port';
import type { FaultInjectorPort } from '../shared/ports/fault-injector.port';
import type { ForwardPort } from '../shared/ports/forward.port';
import type { ProcessedLookup, SnapshotPort, StateHashProvider } from '../shared/ports/hooks.port';
import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  ForwardArgs,
  ForwardReply,
  RequestVoteArgs,
  RequestVoteReply,
  WhoIsGMReply,
} from '../shared/types/envelope';
import type { NodeStatus } from '../shared/types/status';
import type { StatsClient } from '../stats/two-phase-coordinator';
import { FaultInjector } from '../transport/fault-injector';
import { RequestIds, RpcClient, RpcServer, TermGate } from '../transport/rpc';
import { ElectionStub, ForwardStub, ReplicationStub } from '../transport/stubs';
import { TcpTransport } from '../transport/tcp-transport';
import { createStatsClient } from './stats-rpc';

export interface CoreDeps {
  nodeId: number;
  configPath: string;
  dataDir: string;
  lookupProcessed: ProcessedLookup;
  stateHash: StateHashProvider;
  /** Optional sink for why `snapshot.json` was discarded on startup (default: a warning on the node logger). */
  onSnapshotDiscarded?: (reason: string) => void;
  /** Node logger (default: pino with `{ nodeId, term, lamport }` on every line, FR-M5-03). */
  logger?: Logger;
  /**
   * A commit handler threw, so this node's state may now differ from the others': fail-stop (default: exit the
   * process; on restart the node rebuilds its state from the log). Tests pass a spy.
   */
  onFatal?: (err: unknown) => void;
}

export interface Core {
  actionLog: ActionLogPort;
  snapshots: SnapshotPort;
  faults: FaultInjectorPort;
  forward: ForwardPort;
  /** Id các node khác, để CommandForwarder hỏi WhoIsGM lần lượt. */
  peers: number[];
  /** RPC client to the Stats service (2PC, KR-10); undefined when cluster.json has no `stats` entry. */
  stats?: StatsClient;
  status(): NodeStatus;
  stop(): Promise<void>;
}

/**
 * Loads configuration and durable stores, wires the Raft cluster core over TCP, and starts transport,
 * replication and consensus. Every handler on `actionLog.onCommitted` first gets the whole committed log
 * from offset 1 (the log is never compacted): GameNode skips what its snapshot already covers, and the
 * 2PC coordinator of a new GM needs every StatsTx* entry to resume a half-done transaction.
 */
export async function startCore(deps: CoreDeps): Promise<Core> {
  const config = await ClusterConfig.fromFile(deps.configPath, deps.nodeId);
  const clock = new LamportClock();
  let consensus: ConsensusModule | undefined;
  const logger = deps.logger ?? createNodeLogger({ nodeId: deps.nodeId, clock, getTerm: () => consensus?.currentTerm() ?? 0 });

  const onFatal = deps.onFatal ?? (() => process.exit(1));

  const meta = new MetaStore(deps.dataDir);
  const log = new LogStore(deps.dataDir);
  const snapshots = new SnapshotStore(deps.dataDir, {
    onDiscard: deps.onSnapshotDiscarded ?? ((reason) => logger.warn({ reason }, 'snapshot discarded')),
  });
  await meta.load();
  await log.load();

  const faultInjector = new FaultInjector({ selfId: deps.nodeId, seed: deps.nodeId });
  const transport = new TcpTransport({
    selfId: deps.nodeId,
    host: config.self.host,
    rpcPort: config.self.rpcPort,
    // The Stats service is one more TCP peer (its replies come back over it); it never takes part in Raft.
    peers: config.stats ? [...config.peers, config.stats] : config.peers,
    faultInjector,
    onHandlerError: (err) => logger.error({ err }, 'transport handler failed'),
  });
  const quorumTracker = new QuorumTracker(config.peers.map((p) => p.id));
  const timer = new ElectionTimer({ minMs: config.electionTimeoutMs[0], maxMs: config.electionTimeoutMs[1] });

  // One TermGate and one RequestIds per node, shared by the client (replies) and the server (requests).
  const termGate = new TermGate({
    currentTerm: () => consensus!.currentTerm(),
    onHigherTerm: async (term) => {
      await consensus!.onHigherTerm(term);
    },
  });
  const requestIds = new RequestIds(deps.nodeId);
  const rpcClient = new RpcClient({ selfId: deps.nodeId, transport, clock, termGate, requestIds });
  const rpcServer = new RpcServer({
    selfId: deps.nodeId,
    transport,
    clock,
    termGate,
    requestIds,
    onHandlerError: (err, env) => logger.error({ err, type: env.type, from: env.senderId }, 'rpc handler failed'),
  });

  const electionStub = new ElectionStub(rpcClient, config.rpcTimeoutMs);
  const replicationStub = new ReplicationStub(rpcClient, config.rpcTimeoutMs);
  const forwardStub = new ForwardStub(rpcClient);

  const node = new ConsensusModule({ config, meta, log, timer, electionStub, quorumTracker });
  consensus = node;
  const replication = new ReplicationService({ config, meta, log, consensus: node, replicationStub, quorumTracker });
  const actionLog = new RaftActionLog({
    consensus: node,
    replication,
    log,
    onHandlerError: (err, entry) => {
      logger.fatal({ err, offset: entry.offset, type: entry.type }, 'commit handler failed, stopping the node');
      onFatal(err);
    },
  });
  const forwardHandler = new ForwardHandler({ actionLog, lookupProcessed: deps.lookupProcessed });

  // Every request type a node can receive has a handler (docs/08 §8.1); Stats* go to the Stats service only.
  // RequestVote/AppendEntries run inside the TermGate and never wait on an RPC reply.
  rpcServer.register<RequestVoteArgs, RequestVoteReply>(
    'RequestVote',
    async (_from, env) => (await node.handleRequestVote(env.term, env.payload)).reply,
  );
  rpcServer.register<AppendEntriesArgs, AppendEntriesReply>('AppendEntries', (_from, env) =>
    replication.handleAppendEntries(env.term, env.payload),
  );
  rpcServer.register<ForwardArgs, ForwardReply>('Forward', (_from, env) => forwardHandler.handleForward(env.payload));
  rpcServer.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({
    leaderId: node.roleInfo().leaderId,
    term: node.currentTerm(),
  }));

  await transport.start();
  replication.start();
  node.start();

  return {
    actionLog,
    snapshots,
    faults: faultInjector,
    forward: forwardStub,
    peers: config.peers.map((p) => p.id),
    ...(config.stats ? { stats: createStatsClient(rpcClient, config.stats.id) } : {}),
    status(): NodeStatus {
      const info = node.roleInfo();
      return {
        nodeId: deps.nodeId,
        role: info.role,
        term: info.term,
        leaderId: info.leaderId,
        ready: info.ready,
        lastOffset: log.lastOffset(),
        commitOffset: replication.commitOffset(),
        lastApplied: replication.lastApplied(),
        stateHash: deps.stateHash(),
        lamport: clock.now(),
        peers: quorumTracker.peerStatuses(config.electionTimeoutMs[1]),
      };
    },
    async stop(): Promise<void> {
      replication.stop();
      node.stop();
      rpcClient.close();
      await transport.stop();
    },
  };
}
