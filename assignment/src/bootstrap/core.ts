/**
 * Composition root của lõi cụm — owner: Qbao (QB-07, QB-08).
 * Chỉ file trong src/bootstrap/ và src/main.ts được `new` các lớp hạ tầng cụ thể
 * (TcpTransport, LogStore, MetaStore, RaftActionLog, ...). Kiểm bởi test/architecture.
 */
import { LamportClock } from '../clock/lamport';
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
import { FaultInjector } from '../transport/fault-injector';
import { RpcClient, RpcServer } from '../transport/rpc';
import { ElectionStub, ForwardStub, ReplicationStub } from '../transport/stubs';
import { TcpTransport } from '../transport/tcp-transport';

export interface CoreDeps {
  nodeId: number;
  configPath: string;
  dataDir: string;
  lookupProcessed: ProcessedLookup;
  stateHash: StateHashProvider;
  /**
   * The game's state hash algorithm (src/game/hash.ts `hashState`), needed only if the game saves
   * snapshots with an object `state`. Per hooks.port, `state` is normally the canonical JSON string,
   * which SnapshotStore verifies as sha256(state) without knowing the format (docs/05 §5.4).
   */
  hashState?: (state: unknown) => string;
  /** Optional sink for why `snapshot.json` was discarded on startup (e.g. `logger.warn`). */
  onSnapshotDiscarded?: (reason: string) => void;
}

export interface Core {
  actionLog: ActionLogPort;
  snapshots: SnapshotPort;
  faults: FaultInjectorPort;
  forward: ForwardPort;
  /** Id các node khác, để CommandForwarder hỏi WhoIsGM lần lượt. */
  peers: number[];
  status(): NodeStatus;
  stop(): Promise<void>;
}

/**
 * Loads configuration and durable stores, wires the Raft cluster core over TCP,
 * and starts transport, replication, and consensus modules.
 */
export async function startCore(deps: CoreDeps): Promise<Core> {
  const config = await ClusterConfig.fromFile(deps.configPath, deps.nodeId);
  const clock = new LamportClock();

  const meta = new MetaStore(deps.dataDir);
  const log = new LogStore(deps.dataDir);
  const snapshots = new SnapshotStore(deps.dataDir, {
    hashState: deps.hashState,
    onDiscard: deps.onSnapshotDiscarded,
  });

  await meta.load();
  await log.load();
  const snap = await snapshots.load();

  const initialApplied =
    snap && snap.lastIncludedOffset <= meta.commitOffset && snap.lastIncludedOffset <= log.lastOffset()
      ? snap.lastIncludedOffset
      : 0;

  const faultInjector = new FaultInjector({ selfId: deps.nodeId, seed: deps.nodeId });
  const transport = new TcpTransport({
    selfId: deps.nodeId,
    host: config.self.host,
    rpcPort: config.self.rpcPort,
    peers: config.peers,
    faultInjector,
  });
  const quorumTracker = new QuorumTracker(config.peers.map((p) => p.id));
  const timer = new ElectionTimer({
    minMs: config.electionTimeoutMs[0],
    maxMs: config.electionTimeoutMs[1],
  });

  let consensus!: ConsensusModule;
  const rpcClient = new RpcClient({
    selfId: deps.nodeId,
    transport,
    clock,
    getTerm: () => consensus.currentTerm(),
    onHigherTerm: async (t) => { await consensus.onHigherTerm(t); },
  });
  const rpcServer = new RpcServer({
    selfId: deps.nodeId,
    transport,
    clock,
    termGuard: {
      currentTerm: () => consensus.currentTerm(),
      onHigherTerm: async (t) => { await consensus.onHigherTerm(t); },
    },
  });

  const electionStub = new ElectionStub(rpcClient, config.rpcTimeoutMs);
  const replicationStub = new ReplicationStub(rpcClient, config.rpcTimeoutMs);
  const forwardStub = new ForwardStub(rpcClient);

  consensus = new ConsensusModule({
    config,
    meta,
    log,
    timer,
    electionStub,
    quorumTracker,
  });
  const replication = new ReplicationService({
    config,
    meta,
    log,
    consensus,
    replicationStub,
    quorumTracker,
    initialAppliedOffset: initialApplied,
  });
  const actionLog = new RaftActionLog({
    consensus,
    replication,
    log,
    initialReplayOffset: initialApplied,
  });
  const forwardHandler = new ForwardHandler({
    actionLog,
    lookupProcessed: deps.lookupProcessed,
  });

  rpcServer.register<RequestVoteArgs, RequestVoteReply>(
    'RequestVote',
    async (_from, env) => (await consensus.handleRequestVote(env.term, env.payload)).reply,
  );
  rpcServer.register<AppendEntriesArgs, AppendEntriesReply>(
    'AppendEntries',
    (_from, env) => replication.handleAppendEntries(env.term, env.payload),
  );
  rpcServer.register<ForwardArgs, ForwardReply>(
    'Forward',
    (_from, env) => forwardHandler.handleForward(env.payload),
  );
  rpcServer.register<Record<string, never>, WhoIsGMReply>(
    'WhoIsGM',
    () => ({ leaderId: consensus.roleInfo().leaderId, term: consensus.currentTerm() }),
  );

  await transport.start();
  replication.start();
  consensus.start();

  return {
    actionLog,
    snapshots,
    faults: faultInjector,
    forward: forwardStub,
    peers: config.peers.map((p) => p.id),
    status(): NodeStatus {
      const info = consensus.roleInfo();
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
      consensus.stop();
      rpcClient.close();
      await transport.stop();
    },
  };
}
