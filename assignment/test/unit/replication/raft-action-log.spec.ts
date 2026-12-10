import { ClusterConfig, type RawClusterConfig } from '../../../src/cluster/cluster-config';
import { ConsensusModule, type ElectionRpcStub } from '../../../src/cluster/consensus';
import { ElectionTimer } from '../../../src/cluster/election-timer';
import { MetaStore, type FsOps as MetaFsOps } from '../../../src/cluster/meta-store';
import { QuorumTracker } from '../../../src/cluster/quorum-tracker';
import { LogStore, type FsOps as LogFsOps } from '../../../src/replication/log-store';
import { RaftActionLog } from '../../../src/replication/raft-action-log';
import {
  ReplicationService,
  type IntervalScheduler,
  type ReplicationRpcStub,
} from '../../../src/replication/replication.service';
import { NotLeaderError, type LogEntry, type ProposedEntry, type RoleInfo } from '../../../src/shared/ports/action-log.port';
import type { AppendEntriesArgs, AppendEntriesReply, NodeId } from '../../../src/shared/types/envelope';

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

function makeClusterConfig(selfId: NodeId, nodeIds: NodeId[] = [1, 2, 3]): ClusterConfig {
  const raw: RawClusterConfig = {
    heartbeatMs: 300,
    electionTimeoutMs: [1500, 3000],
    rpcTimeoutMs: 500,
    phaseDeadlineMs: { NIGHT: 30000, DAY: 60000 },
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

function makeEntry(offset: number, term: number, targetId = `p${offset}`): LogEntry<'CastVote'> {
  return {
    offset,
    term,
    type: 'CastVote',
    requestId: `req-${offset}`,
    clientId: 'c1',
    clientSeq: offset,
    payload: { targetId },
  };
}

function makeManualScheduler(): IntervalScheduler {
  return {
    setInterval() {
      return 1;
    },
    clearInterval() {
      return undefined;
    },
  };
}

async function createNode(opts: {
  selfId?: NodeId;
  nodeIds?: NodeId[];
  initialTerm?: number;
  initialCommit?: number;
  initialEntries?: LogEntry[];
  appendEntriesImpl?: ReplicationRpcStub['appendEntries'];
  grantVotes?: boolean;
}) {
  const selfId = opts.selfId ?? 1;
  const nodeIds = opts.nodeIds ?? [1, 2, 3];
  const config = makeClusterConfig(selfId, nodeIds);
  const fsOps = createMemoryFsOps();
  const meta = new MetaStore(`/mem/n${selfId}`, fsOps);
  await meta.load();
  if ((opts.initialTerm ?? 0) > 0 || (opts.initialCommit ?? 0) > 0) {
    await meta.save({
      currentTerm: opts.initialTerm ?? 0,
      votedFor: null,
      commitOffset: opts.initialCommit ?? 0,
    });
  }
  const log = new LogStore(`/mem/n${selfId}`, fsOps);
  await log.load();
  if (opts.initialEntries && opts.initialEntries.length > 0) {
    await log.append(opts.initialEntries);
  }

  const timer = new ElectionTimer({ minMs: 1500, maxMs: 3000 });
  const quorumTracker = new QuorumTracker(config.peers.map((p) => p.id), () => 1000);
  const electionStub: ElectionRpcStub = {
    async requestVote() {
      return { term: meta.currentTerm, reply: { granted: opts.grantVotes ?? true } };
    },
  };
  const consensus = new ConsensusModule({
    config,
    meta,
    log,
    timer,
    electionStub,
    quorumTracker,
  });

  const replicationStub: ReplicationRpcStub = {
    appendEntries: opts.appendEntriesImpl ?? (async (_to: NodeId, args: AppendEntriesArgs) => {
      const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
      return { term: meta.currentTerm, reply: { success: true, lastOffset: last } satisfies AppendEntriesReply };
    }),
  };

  const replication = new ReplicationService({
    config,
    meta,
    log,
    consensus,
    replicationStub,
    quorumTracker,
    scheduler: makeManualScheduler(),
  });

  return { config, meta, log, consensus, replication };
}

async function flushUntil(predicate: () => boolean, maxTicks = 60): Promise<void> {
  for (let i = 0; i < maxTicks && !predicate(); i++) {
    await Promise.resolve();
  }
}

const onHandlerError = jest.fn();

describe('UT-M4-05 RaftActionLog', () => {
  beforeEach(() => onHandlerError.mockClear());

  it('UT-M4-05 backup node propose() rejects with NotLeaderError(leaderId, NOT_LEADER)', async () => {
    const { consensus, replication, log } = await createNode({ selfId: 2, initialTerm: 3 });
    replication.start();
    await consensus.acknowledgeLeader(1, 3);

    const actionLog = new RaftActionLog({ consensus, replication, log, onHandlerError });
    const proposed: ProposedEntry<'CastVote'> = {
      type: 'CastVote',
      requestId: 'r-1',
      payload: { targetId: 'p1' },
    };

    await expect(actionLog.propose(proposed)).rejects.toMatchObject({
      name: 'Error',
      leaderId: 1,
      reason: 'NOT_LEADER',
    });
    await expect(actionLog.propose(proposed)).rejects.toBeInstanceOf(NotLeaderError);
    replication.stop();
  });

  it('UT-M4-05 unready GM propose() rejects with NotLeaderError(selfId, NOT_READY)', async () => {
    // Keep AppendEntries pending so NoOp never reaches quorum and GM stays !ready.
    const resolvers: Array<(res: { term: number; reply: AppendEntriesReply }) => void> = [];
    const { consensus, replication, log } = await createNode({
      selfId: 1,
      appendEntriesImpl: () => new Promise((resolve) => {
        resolvers.push(resolve);
      }),
    });
    replication.start();
    await consensus.onElectionTimeout();
    await flushUntil(() => resolvers.length > 0);

    const actionLog = new RaftActionLog({ consensus, replication, log, onHandlerError });
    expect(actionLog.roleInfo()).toEqual({ role: 'GM', term: 1, leaderId: 1, ready: false });

    const proposed: ProposedEntry<'CastVote'> = {
      type: 'CastVote',
      requestId: 'r-unready',
      payload: { targetId: 'p2' },
    };
    await expect(actionLog.propose(proposed)).rejects.toMatchObject({
      leaderId: 1,
      reason: 'NOT_READY',
    });
    await expect(actionLog.propose(proposed)).rejects.toBeInstanceOf(NotLeaderError);

    for (const resolve of resolvers) {
      resolve({ term: 1, reply: { success: false, lastOffset: 0 } });
    }
    await flushUntil(() => false, 10);
    replication.stop();
  });

  it('UT-M4-05 ready GM propose() resolves { offset, term } upon quorum commit and reflects consensus & replication state', async () => {
    const { consensus, replication, log } = await createNode({ selfId: 1 });
    const actionLog = new RaftActionLog({ consensus, replication, log, onHandlerError });

    const transitions: RoleInfo[] = [];
    actionLog.onRoleChanged((info) => transitions.push(info));

    replication.start();
    await consensus.onElectionTimeout();
    await flushUntil(() => actionLog.roleInfo().ready);

    expect(actionLog.roleInfo()).toEqual({ role: 'GM', term: 1, leaderId: 1, ready: true });
    expect(transitions.some((t) => t.role === 'CANDIDATE' && !t.ready)).toBe(true);
    expect(transitions.some((t) => t.role === 'GM' && t.ready)).toBe(true);

    const res = await actionLog.propose({
      type: 'CastVote',
      requestId: 'r-ok',
      clientId: 'c1',
      clientSeq: 1,
      payload: { targetId: 'p3' },
    });

    expect(res).toEqual({ offset: 2, term: 1 });
    expect(actionLog.lastApplied()).toBe(2);
    expect(log.get(2)?.type).toBe('CastVote');
    replication.stop();
  });

  it('UT-M4-05 onCommitted replays persisted committed entries after initialReplayOffset and delivers live commits in strict ascending order without gaps or duplicates', async () => {
    const persisted: LogEntry[] = [
      makeEntry(1, 1, 'p1'),
      makeEntry(2, 1, 'p2'),
      makeEntry(3, 2, 'p3'),
      makeEntry(4, 2, 'p4'),
    ];
    const { consensus, replication, log } = await createNode({
      selfId: 1,
      initialTerm: 2,
      initialCommit: 4,
      initialEntries: persisted,
    });

    // Simulate startCore(): replication.start() replays persisted commitOffset before app attaches handler.
    replication.start();
    expect(replication.lastApplied()).toBe(4);

    // Snapshot already covered offsets 1..2, so replay should start at offset 3.
    const actionLog = new RaftActionLog({
      consensus,
      replication,
      log,
      initialReplayOffset: 2,
      onHandlerError,
    });

    const delivered: number[] = [];
    actionLog.onCommitted((entry) => {
      delivered.push(entry.offset);
    });
    expect(delivered).toEqual([3, 4]);

    // Become GM (appends NoOp at offset 5) and propose live entry (offset 6).
    await consensus.onElectionTimeout();
    await flushUntil(() => actionLog.roleInfo().ready);

    const res = await actionLog.propose({
      type: 'CastVote',
      requestId: 'r-live',
      payload: { targetId: 'p6' },
    });
    expect(res).toEqual({ offset: 6, term: 3 });
    expect(delivered).toEqual([3, 4, 5, 6]);
    expect(actionLog.lastApplied()).toBe(6);

    // Also verify default initialReplayOffset (0) replays from offset 1 without duplicating live commits.
    const fullReplay: number[] = [];
    const freshActionLog = new RaftActionLog({ consensus, replication, log, onHandlerError });
    freshActionLog.onCommitted((entry) => {
      fullReplay.push(entry.offset);
    });
    expect(fullReplay).toEqual([1, 2, 3, 4, 5, 6]);

    await actionLog.propose({ type: 'CastVote', requestId: 'r-live-2', payload: { targetId: 'p7' } });
    expect(delivered).toEqual([3, 4, 5, 6, 7]);
    expect(fullReplay).toEqual([1, 2, 3, 4, 5, 6, 7]);

    replication.stop();
  });

  it('UT-M4-05 a handler registered before replication.start() also skips offsets up to initialReplayOffset', async () => {
    const persisted = [makeEntry(1, 1), makeEntry(2, 1), makeEntry(3, 1)];
    const { consensus, replication, log } = await createNode({ initialTerm: 1, initialCommit: 3, initialEntries: persisted });
    const actionLog = new RaftActionLog({ consensus, replication, log, initialReplayOffset: 2, onHandlerError });

    const delivered: number[] = [];
    actionLog.onCommitted((entry) => delivered.push(entry.offset));
    expect(delivered).toEqual([]);

    replication.start();
    expect(delivered).toEqual([3]);
    replication.stop();
  });

  it('UT-M4-05 a throwing handler does not stop the others, each handler gets a copy, and one registered inside a delivery sees each entry once', async () => {
    const { consensus, replication, log } = await createNode({ selfId: 1, nodeIds: [1], initialTerm: 1 });
    replication.start();
    const actionLog = new RaftActionLog({ consensus, replication, log, onHandlerError });
    await consensus.onElectionTimeout();
    await flushUntil(() => actionLog.roleInfo().ready); // NoOp at offset 1 committed

    const boom = new Error('apply failed');
    actionLog.onCommitted((entry) => {
      (entry.payload as Record<string, unknown>).mutated = true;
      if (entry.offset === 2) throw boom;
    });
    const seen: number[] = [];
    const late: number[] = [];
    actionLog.onCommitted((entry) => {
      seen.push(entry.offset);
      expect(entry.payload).not.toHaveProperty('mutated');
      if (entry.offset === 2) actionLog.onCommitted((e) => late.push(e.offset));
    });

    await actionLog.propose({ type: 'CastVote', requestId: 'r-2', payload: { targetId: 'p2' } });
    await actionLog.propose({ type: 'CastVote', requestId: 'r-3', payload: { targetId: 'p3' } });

    expect(seen).toEqual([1, 2, 3]);
    expect(late).toEqual([1, 2, 3]);
    expect(onHandlerError).toHaveBeenCalledTimes(1);
    expect(onHandlerError).toHaveBeenCalledWith(boom, expect.objectContaining({ offset: 2 }));
    expect(log.get(2)?.payload).toEqual({ targetId: 'p2' });
    replication.stop();
  });
});
