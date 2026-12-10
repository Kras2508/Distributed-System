import { ClusterConfig, type RawClusterConfig } from '../../../src/cluster/cluster-config';
import { ConsensusModule, type ElectionRpcStub } from '../../../src/cluster/consensus';
import { ElectionTimer } from '../../../src/cluster/election-timer';
import { MetaStore, type FsOps as MetaFsOps } from '../../../src/cluster/meta-store';
import { QuorumTracker } from '../../../src/cluster/quorum-tracker';
import {
  computeBacktrackNextOffset,
  computeNewCommitOffset,
  findConflictPlan,
  findFirstOffsetOfTerm,
  findLastOffsetOfTerm,
} from '../../../src/replication/log-matcher';
import { LogStore, type FsOps as LogFsOps } from '../../../src/replication/log-store';
import { ProposalWaiterQueue } from '../../../src/replication/proposal-waiters';
import {
  MAX_BATCH_ENTRIES,
  ReplicationService,
  type IntervalScheduler,
  type ReplicationRpcStub,
} from '../../../src/replication/replication.service';
import { NotLeaderError, type LogEntry, type ProposedEntry, type ProposeResult } from '../../../src/shared/ports/action-log.port';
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

/**
 * Waits until the service is idle. Stubs and FsOps here are in-memory promises, so every step (RPC, append,
 * retry) is a microtask, and Node drains all microtasks before a setImmediate callback: no wall-clock wait.
 */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function makeManualScheduler(): {
  scheduler: IntervalScheduler;
  callbacks: Array<{ id: number; cb: () => void; ms: number }>;
  cleared: number[];
} {
  let nextId = 1;
  const callbacks: Array<{ id: number; cb: () => void; ms: number }> = [];
  const cleared: number[] = [];
  return {
    callbacks,
    cleared,
    scheduler: {
      setInterval(cb: () => void, ms: number) {
        const id = nextId++;
        callbacks.push({ id, cb, ms });
        return id;
      },
      clearInterval(handle: unknown) {
        cleared.push(handle as number);
      },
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
    now: () => 1000,
  });

  const sentCalls: Array<{ to: NodeId; args: AppendEntriesArgs }> = [];
  const replicationStub: ReplicationRpcStub = {
    async appendEntries(to, args, timeoutMs) {
      sentCalls.push({ to, args });
      if (opts.appendEntriesImpl) {
        return opts.appendEntriesImpl(to, args, timeoutMs);
      }
      const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
      return { term: consensus.currentTerm(), reply: { success: true, lastOffset: last } };
    },
  };

  const manual = makeManualScheduler();
  const service = new ReplicationService({
    config,
    meta,
    log,
    consensus,
    replicationStub,
    quorumTracker,
    scheduler: manual.scheduler,
  });

  return { config, meta, log, consensus, quorumTracker, service, sentCalls, manual };
}

describe('LogMatcher and ReplicationService (UT-M4-02)', () => {
  it('UT-M4-02-01 rejects stale term (term < currentTerm) without modifying log or leaderId', async () => {
    const { log, consensus, service } = await createNode({
      selfId: 2,
      initialTerm: 5,
      initialEntries: [makeEntry(1, 3)],
    });
    service.start();

    const reply = await service.handleAppendEntries(4, {
      leaderId: 1,
      prevTerm: 3,
      prevOffset: 1,
      entries: [makeEntry(2, 4)],
      commitOffset: 1,
    });

    expect(reply).toEqual({ success: false, lastOffset: 1 });
    expect(consensus.roleInfo().leaderId).toBeNull();
    expect(log.lastOffset()).toBe(1);
    service.stop();
  });

  it('UT-M4-02-02 rejects prevOffset > lastOffset returning conflictOffset = lastOffset + 1', async () => {
    const { service } = await createNode({
      selfId: 2,
      initialTerm: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 2)],
    });
    service.start();

    const reply = await service.handleAppendEntries(2, {
      leaderId: 1,
      prevTerm: 2,
      prevOffset: 4,
      entries: [makeEntry(5, 2)],
      commitOffset: 0,
    });

    expect(reply).toEqual({
      success: false,
      lastOffset: 2,
      conflictOffset: 3,
    });
    service.stop();
  });

  it('UT-M4-02-03 rejects (prevOffset, prevTerm) mismatch with conflictTerm and first offset of conflictTerm', async () => {
    const { service } = await createNode({
      selfId: 2,
      initialTerm: 4,
      initialEntries: [
        makeEntry(1, 1),
        makeEntry(2, 2),
        makeEntry(3, 2),
        makeEntry(4, 2),
        makeEntry(5, 3),
      ],
    });
    service.start();

    const reply = await service.handleAppendEntries(4, {
      leaderId: 1,
      prevTerm: 3,
      prevOffset: 4,
      entries: [makeEntry(5, 4)],
      commitOffset: 0,
    });

    expect(reply).toEqual({
      success: false,
      lastOffset: 5,
      conflictTerm: 2,
      conflictOffset: 2,
    });
    service.stop();
  });

  it('UT-M4-02-04 truncates conflicting suffix from conflict offset onward and appends leader entries', async () => {
    const { log, service } = await createNode({
      selfId: 2,
      initialTerm: 3,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 1), makeEntry(3, 1), makeEntry(4, 2)],
    });
    service.start();

    const reply = await service.handleAppendEntries(3, {
      leaderId: 1,
      prevTerm: 1,
      prevOffset: 2,
      entries: [makeEntry(3, 3, 'leader-a'), makeEntry(4, 3, 'leader-b')],
      commitOffset: 0,
    });

    expect(reply).toEqual({ success: true, lastOffset: 4 });
    expect(log.lastOffset()).toBe(4);
    expect(log.termAt(3)).toBe(3);
    expect(log.termAt(4)).toBe(3);
    expect((log.get(3) as LogEntry<'CastVote'>).payload.targetId).toBe('leader-a');
    expect((log.get(4) as LogEntry<'CastVote'>).payload.targetId).toBe('leader-b');
    service.stop();
  });

  it('UT-M4-02-05 handles idempotent duplicate entries without truncating or duplicating', async () => {
    const e1 = makeEntry(1, 1);
    const e2 = makeEntry(2, 2);
    const e3 = makeEntry(3, 2);
    const { log, service } = await createNode({
      selfId: 2,
      initialTerm: 2,
      initialEntries: [e1, e2, e3],
    });
    service.start();

    const reply = await service.handleAppendEntries(2, {
      leaderId: 1,
      prevTerm: 1,
      prevOffset: 1,
      entries: [e2, e3],
      commitOffset: 0,
    });

    expect(reply).toEqual({ success: true, lastOffset: 3 });
    expect(log.lastOffset()).toBe(3);
    expect(log.slice(1)).toEqual([e1, e2, e3]);
    service.stop();
  });

  it('UT-M4-02-06 refuses to truncate committed entries when truncateFrom <= commitOffset', async () => {
    const { log, service } = await createNode({
      selfId: 2,
      initialTerm: 3,
      initialCommit: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 2)],
    });
    service.start();

    await expect(
      service.handleAppendEntries(3, {
        leaderId: 1,
        prevTerm: 1,
        prevOffset: 1,
        entries: [makeEntry(2, 3)],
        commitOffset: 2,
      }),
    ).rejects.toThrow('Cannot truncate committed log entry');

    expect(log.termAt(2)).toBe(2);
    service.stop();
  });

  it('UT-M4-02-07 backup advances commitOffset safely, persists meta, and fires onCommitted in order', async () => {
    const { meta, service } = await createNode({
      selfId: 2,
      initialTerm: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 1), makeEntry(3, 1)],
    });
    const applied: number[] = [];
    service.onCommitted((entry) => applied.push(entry.offset));
    service.start();

    // Heartbeat matches up to prevOffset=2 even though log has unverified entry 3 and leaderCommit=5.
    const r1 = await service.handleAppendEntries(2, {
      leaderId: 1,
      prevTerm: 1,
      prevOffset: 2,
      entries: [],
      commitOffset: 5,
    });
    expect(r1).toEqual({ success: true, lastOffset: 3 });
    expect(service.commitOffset()).toBe(2);
    expect(service.lastApplied()).toBe(2);
    expect(meta.commitOffset).toBe(2);
    expect(applied).toEqual([1, 2]);

    // Appending entry 4 advances lastMatched to 4 and commits 3..4.
    const r2 = await service.handleAppendEntries(2, {
      leaderId: 1,
      prevTerm: 1,
      prevOffset: 3,
      entries: [makeEntry(4, 2)],
      commitOffset: 5,
    });
    expect(r2).toEqual({ success: true, lastOffset: 4 });
    expect(service.commitOffset()).toBe(4);
    expect(service.lastApplied()).toBe(4);
    expect(meta.commitOffset).toBe(4);
    expect(applied).toEqual([1, 2, 3, 4]);
    service.stop();
  });

  it('UT-M4-02-08 GM appends NoOp immediately on election, becomes ready on quorum, and caps batch to <= 50', async () => {
    const initialEntries = Array.from({ length: 120 }, (_, i) => makeEntry(i + 1, 1));
    const { log, consensus, service, sentCalls, manual } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 1,
      initialEntries,
    });
    const committed: LogEntry[] = [];
    service.onCommitted((entry) => committed.push(entry));
    service.start();

    // Make node 1 GM in term 2.
    await consensus.onElectionTimeout();
    // Wait for async NoOp append + immediate replicateNow().
    await settle();

    expect(consensus.roleInfo().role).toBe('GM');
    expect(log.lastOffset()).toBe(121);
    expect(log.get(121)?.type).toBe('NoOp');
    expect(log.get(121)?.term).toBe(2);
    expect(consensus.roleInfo().ready).toBe(true);
    expect(service.commitOffset()).toBe(121);
    expect(committed).toHaveLength(121);
    expect(manual.callbacks).toHaveLength(1);
    expect(manual.callbacks[0].ms).toBe(300);

    // Triggering replicateNow from offset 1 caps each AppendEntries batch at MAX_BATCH_ENTRIES (50).
    await service.handleAppendEntries(3, {
      leaderId: 2,
      prevTerm: 2,
      prevOffset: 121,
      entries: [],
      commitOffset: 121,
    });
    expect(consensus.roleInfo().role).toBe('BACKUP');
    expect(manual.cleared.length).toBeGreaterThanOrEqual(1);

    // Re-elect in term 4 with followers starting at offset 0 (simulated rejection conflictOffset=1).
    let rejectFirst = true;
    const nodeB = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 1,
      initialEntries,
      appendEntriesImpl: async (_to, args) => {
        if (rejectFirst && args.prevOffset > 0) {
          return { term: 2, reply: { success: false, lastOffset: 0, conflictOffset: 1 } };
        }
        const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
        return { term: 2, reply: { success: true, lastOffset: last } };
      },
    });
    nodeB.service.start();
    await nodeB.consensus.onElectionTimeout();
    await settle();
    rejectFirst = false;

    // Each peer rejects the first send (prevOffset 120, before the NoOp); the immediate retry resends from offset 1,
    // capped at MAX_BATCH_ENTRIES, and nothing more goes out until the next heartbeat.
    for (const peer of [2, 3]) {
      const sent = nodeB.sentCalls.filter((c) => c.to === peer);
      expect(sent.map((c) => c.args.prevOffset)).toEqual([120, 0]);
      expect(sent[1].args.entries).toHaveLength(MAX_BATCH_ENTRIES);
      expect(sent[1].args.entries[0].offset).toBe(1);
    }
    expect(nodeB.service.peerProgress().get(2)).toEqual({ nextOffset: 51, matchOffset: 50 });

    // The next batch must start at nextOffset (51), not stop at offset MAX_BATCH_ENTRIES.
    nodeB.sentCalls.length = 0;
    await nodeB.service.replicateNow();
    expect(nodeB.sentCalls).toHaveLength(2);
    for (const call of nodeB.sentCalls) {
      expect(call.args.prevOffset).toBe(50);
      expect(call.args.entries.map((e) => e.offset)).toEqual(Array.from({ length: MAX_BATCH_ENTRIES }, (_, i) => 51 + i));
    }
    expect(nodeB.service.peerProgress().get(2)).toEqual({ nextOffset: 101, matchOffset: 100 });

    service.stop();
    nodeB.service.stop();
    expect(sentCalls.length).toBeGreaterThan(0);
  });

  it('UT-M4-02-09 GM backtracks via conflictTerm/conflictOffset, handles RPC errors, and steps down on higher term', async () => {
    let mode: 'conflictTerm' | 'throw' | 'higherTerm' = 'conflictTerm';
    const { consensus, service, sentCalls } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 1), makeEntry(3, 2), makeEntry(4, 2), makeEntry(5, 2)],
      appendEntriesImpl: async (to, args) => {
        if (mode === 'throw') throw new Error('network down');
        if (mode === 'higherTerm') return { term: 9, reply: { success: false, lastOffset: 0 } };
        // Peer 2 has a term-1 entry where the leader has term 2 (from offset 3); peer 3 matches up to offset 3.
        if (to === 2 && args.prevOffset >= 3) {
          return { term: 3, reply: { success: false, lastOffset: 4, conflictTerm: 1, conflictOffset: 1 } };
        }
        if (to === 3 && args.prevOffset > 3) return { term: 3, reply: { success: false, lastOffset: 3 } };
        const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
        return { term: 3, reply: { success: true, lastOffset: last } };
      },
    });
    service.start();
    await consensus.onElectionTimeout(); // GM in term 3, NoOp at offset 6
    await settle();

    const prevOffsetsTo = (peer: number) => sentCalls.filter((c) => c.to === peer).map((c) => c.args.prevOffset);
    // conflictTerm 1 jumps peer 2 past the leader's whole term-2 run; peer 3 (no hint) steps back one by one.
    expect(prevOffsetsTo(2)).toEqual([5, 2]);
    expect(prevOffsetsTo(3)).toEqual([5, 4, 3]);
    expect(service.peerProgress().get(2)).toEqual({ nextOffset: 7, matchOffset: 6 });
    expect(service.peerProgress().get(3)).toEqual({ nextOffset: 7, matchOffset: 6 });
    expect(service.commitOffset()).toBe(6);

    mode = 'throw';
    await service.replicateNow();
    expect(consensus.roleInfo().role).toBe('GM');

    mode = 'higherTerm';
    await service.replicateNow();
    expect(consensus.roleInfo().role).toBe('BACKUP');
    expect(consensus.currentTerm()).toBe(9);
    service.stop();
  });

  it('UT-M4-02-10 pure LogMatcher helpers cover conflict terms, backtracking, and Raft Figure 8 commit rule', async () => {
    const fsOps = createMemoryFsOps();
    const log = new LogStore('/mem/matcher', fsOps);
    await log.load();
    await log.append([
      makeEntry(1, 1),
      makeEntry(2, 2),
      makeEntry(3, 2),
      makeEntry(4, 2),
      makeEntry(5, 3),
    ]);

    expect(findFirstOffsetOfTerm(log, 4, 2)).toBe(2);
    expect(findFirstOffsetOfTerm(log, 1, 1)).toBe(1);
    expect(findLastOffsetOfTerm(log, 2)).toBe(4);
    expect(findLastOffsetOfTerm(log, 99)).toBe(0);

    expect(findConflictPlan(log, [makeEntry(3, 2), makeEntry(4, 4), makeEntry(5, 4)])).toEqual({
      truncateFrom: 4,
      toAppend: [makeEntry(4, 4), makeEntry(5, 4)],
    });
    expect(findConflictPlan(log, [makeEntry(4, 2), makeEntry(5, 3), makeEntry(6, 4)])).toEqual({
      truncateFrom: null,
      toAppend: [makeEntry(6, 4)],
    });
    expect(findConflictPlan(log, [makeEntry(5, 3)])).toEqual({ truncateFrom: null, toAppend: [] });

    expect(computeBacktrackNextOffset(log, 5, { success: false, lastOffset: 4, conflictTerm: 2, conflictOffset: 2 })).toBe(5);
    expect(computeBacktrackNextOffset(log, 5, { success: false, lastOffset: 2, conflictTerm: 9, conflictOffset: 2 })).toBe(2);
    expect(computeBacktrackNextOffset(log, 5, { success: false, lastOffset: 2, conflictOffset: 3 })).toBe(3);
    expect(computeBacktrackNextOffset(log, 5, { success: false, lastOffset: 2 })).toBe(4);
    expect(computeBacktrackNextOffset(log, 1, { success: false, lastOffset: 0 })).toBe(1);

    // Raft Figure 8: entry at offset 4 has term 2 (< currentTerm 4); even replicated on all 5 nodes, cannot commit directly!
    expect(computeNewCommitOffset(log, 1, 4, [5, 5, 5, 5], 3)).toBe(1);
    // Entry at offset 5 has term 3; when currentTerm is 3 and quorum=3 has match>=5, commits 5.
    expect(computeNewCommitOffset(log, 1, 3, [5, 5, 0, 0], 3)).toBe(5);
    expect(computeNewCommitOffset(log, 1, 3, [5, 0, 0, 0], 3)).toBe(1);
  });

  it('UT-M4-02-11 start replays persisted committed entries and supports 1-node GM readiness', async () => {
    const { consensus, service } = await createNode({
      selfId: 1,
      nodeIds: [1],
      initialTerm: 1,
      initialCommit: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 1)],
    });
    const replayed: number[] = [];
    service.onCommitted((e) => replayed.push(e.offset));
    service.start();

    expect(replayed).toEqual([1, 2]);
    expect(service.lastApplied()).toBe(2);

    await consensus.onElectionTimeout();
    await settle();

    expect(consensus.roleInfo().role).toBe('GM');
    expect(consensus.roleInfo().ready).toBe(true);
    expect(service.commitOffset()).toBe(3);
    expect(replayed).toEqual([1, 2, 3]);
    service.stop();
  });
});

describe('Propose, Raft Figure 8 Commit, and Backtrack Retry (UT-M4-03)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('UT-M4-03-01 enforces Raft Figure 8: never commits old-term entry by counting until a current-term entry reaches majority', async () => {
    let allowTerm4Commit = false;
    const { log, consensus, service } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3, 4, 5],
      initialTerm: 3,
      initialCommit: 1,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 2, 'fig8')],
      appendEntriesImpl: async (to, args) => {
        if (to === 2 || to === 3) {
          if (!allowTerm4Commit && args.prevOffset >= 2) {
            return { term: 4, reply: { success: false, lastOffset: 1, conflictOffset: 2 } };
          }
          if (!allowTerm4Commit) {
            // Peers 2 and 3 acknowledge only up to offset 2 (term 2), not offset 3 (term 4).
            return { term: 4, reply: { success: true, lastOffset: 2 } };
          }
          const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
          return { term: 4, reply: { success: true, lastOffset: last } };
        }
        return { term: 4, reply: { success: false, lastOffset: 1, conflictOffset: 2 } };
      },
    });
    const committed: number[] = [];
    service.onCommitted((entry) => committed.push(entry.offset));
    service.start();

    await consensus.onElectionTimeout();
    await settle();

    expect(consensus.roleInfo().role).toBe('GM');
    expect(consensus.currentTerm()).toBe(4);
    expect(log.termAt(2)).toBe(2);
    expect(log.get(3)?.type).toBe('NoOp');
    expect(log.termAt(3)).toBe(4);

    // Majority (self + peers 2 & 3 = 3/5) has matchOffset >= 2, but term-4 NoOp at offset 3 is not yet on majority.
    expect(service.peerProgress().get(2)?.matchOffset).toBe(2);
    expect(service.peerProgress().get(3)?.matchOffset).toBe(2);
    expect(service.commitOffset()).toBe(1);
    expect(consensus.roleInfo().ready).toBe(false);

    // Once term-4 NoOp at offset 3 replicates to majority, both offset 2 and offset 3 commit together.
    allowTerm4Commit = true;
    await service.replicateNow();

    expect(service.commitOffset()).toBe(3);
    expect(service.lastApplied()).toBe(3);
    expect(committed).toEqual([1, 2, 3]);
    expect(consensus.roleInfo().ready).toBe(true);
    service.stop();
  });

  it('UT-M4-03-02 rejects propose with NOT_LEADER on backup/stopped and NOT_READY before NoOp commits', async () => {
    let allowAck = false;
    const { consensus, service } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 1,
      appendEntriesImpl: async () => {
        if (!allowAck) {
          return { term: 2, reply: { success: false, lastOffset: 0 } };
        }
        return { term: 2, reply: { success: true, lastOffset: 1 } };
      },
    });

    const sample: ProposedEntry<'CastVote'> = {
      type: 'CastVote',
      requestId: 'req-gate',
      clientId: 'c1',
      clientSeq: 1,
      payload: { targetId: 'p2' },
    };

    // Stopped / Backup rejects with NOT_LEADER.
    await expect(service.propose(sample)).rejects.toMatchObject({ reason: 'NOT_LEADER' });
    service.start();
    await expect(service.propose(sample)).rejects.toMatchObject({ reason: 'NOT_LEADER' });

    // Become GM in term 2, but NoOp has not committed yet -> NOT_READY.
    await consensus.onElectionTimeout();
    await settle();
    expect(consensus.roleInfo().role).toBe('GM');
    expect(consensus.roleInfo().ready).toBe(false);

    await expect(service.propose(sample)).rejects.toMatchObject({ reason: 'NOT_READY' });

    // Once NoOp commits, ready becomes true.
    allowAck = true;
    await service.replicateNow();
    expect(consensus.roleInfo().ready).toBe(true);
    service.stop();
    await expect(service.propose(sample)).rejects.toMatchObject({ reason: 'NOT_LEADER' });
  });

  it('UT-M4-03-03 resolves propose only after quorum commit, applies in order, and rejects pending waiters on step-down or overwrite', async () => {
    const deferredReplies: Array<() => void> = [];
    const { log, consensus, service } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 1,
      appendEntriesImpl: async (_to, args) => {
        const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
        if (args.entries.some((e) => e.type === 'CastVote')) {
          await new Promise<void>((resolve) => deferredReplies.push(resolve));
        }
        return { term: consensus.currentTerm(), reply: { success: true, lastOffset: last } };
      },
    });
    const applied: number[] = [];
    service.onCommitted((entry) => applied.push(entry.offset));
    service.start();

    await consensus.onElectionTimeout();
    await settle();
    expect(consensus.roleInfo().ready).toBe(true);

    let p1Settled = false;
    const p1 = service
      .propose({
        type: 'CastVote',
        requestId: 'r1',
        clientId: 'c1',
        clientSeq: 1,
        payload: { targetId: 'p1' },
      })
      .then((res) => {
        p1Settled = true;
        return res;
      });

    await settle();
    expect(p1Settled).toBe(false);
    expect(log.lastOffset()).toBe(2);

    while (deferredReplies.length > 0) {
      deferredReplies.shift()?.();
    }
    const res1 = await p1;
    expect(res1).toEqual({ offset: 2, term: 2 });
    expect(applied).toEqual([1, 2]);

    // Pending propose rejects with NotLeaderError when GM steps down before commit.
    const p2 = service.propose({
      type: 'CastVote',
      requestId: 'r2',
      clientId: 'c1',
      clientSeq: 2,
      payload: { targetId: 'p2' },
    });
    await settle();

    await service.handleAppendEntries(5, {
      leaderId: 2,
      prevTerm: 2,
      prevOffset: 2,
      entries: [],
      commitOffset: 2,
    });

    await expect(p2).rejects.toBeInstanceOf(NotLeaderError);
    while (deferredReplies.length > 0) {
      deferredReplies.shift()?.();
    }

    // ProposalWaiterQueue rejects overwritten waiter if termAt(offset) !== waiter.term.
    const queue = new ProposalWaiterQueue();
    let overwrittenResult: ProposeResult | null = null;
    let overwrittenErr: unknown = null;
    queue.add({
      offset: 2,
      term: 99,
      resolve: (r) => {
        overwrittenResult = r;
      },
      reject: (e) => {
        overwrittenErr = e;
      },
    });
    queue.resolveCommitted(2, log);
    expect(overwrittenResult).toBeNull();
    expect(overwrittenErr).toBeInstanceOf(NotLeaderError);

    service.stop();
  });

  it('UT-M4-03-05 stop() rejects pending proposals with no leader hint, not the stopping node itself', async () => {
    let acks = true;
    const { consensus, service } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 1,
      appendEntriesImpl: async (_to, args) => {
        const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
        return { term: 2, reply: { success: acks, lastOffset: acks ? last : 0 } };
      },
    });
    service.start();
    await consensus.onElectionTimeout();
    await settle();
    expect(consensus.roleInfo()).toMatchObject({ role: 'GM', ready: true });

    acks = false; // the entry cannot reach a quorum, so the proposal stays pending
    const pending = service.propose({ type: 'NoOp', payload: {} });
    const outcome = pending.catch((err: unknown) => err);
    await settle();
    service.stop();

    const err = await outcome;
    expect(err).toBeInstanceOf(NotLeaderError);
    expect(err).toMatchObject({ leaderId: null, reason: 'NOT_LEADER' });
    // A propose after stop() gets the same: consensus may still say GM, but this node will not serve it.
    await expect(service.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({ leaderId: null, reason: 'NOT_LEADER' });
  });

  it('UT-M4-03-04 triggers immediate backtrack retry on conflict without waiting for heartbeat interval', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    const calls: number[] = [];
    const { consensus, service } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 1), makeEntry(3, 2), makeEntry(4, 2)],
      appendEntriesImpl: async (to, args) => {
        if (to === 2) calls.push(args.prevOffset);
        if (args.prevOffset > 1) {
          return { term: 3, reply: { success: false, lastOffset: 1, conflictTerm: 9, conflictOffset: 2 } };
        }
        const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
        return { term: 3, reply: { success: true, lastOffset: last } };
      },
    });

    service.start();
    await consensus.onElectionTimeout();
    // Advance only 10ms (< heartbeatMs=300ms): immediate retry should complete backtrack and commit!
    await jest.advanceTimersByTimeAsync(10);

    expect(calls[0]).toBe(4);
    expect(calls).toContain(1);
    expect(service.commitOffset()).toBe(5);
    expect(consensus.roleInfo().ready).toBe(true);
    service.stop();
  });

  it('UT-M4-03-06 heartbeat ticks keep sending while an AppendEntries is unanswered; late replies never move a peer backwards', async () => {
    const pending: Array<{ args: AppendEntriesArgs; answer: (reply: AppendEntriesReply) => void }> = [];
    const { consensus, service, manual } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 1)],
      appendEntriesImpl: async (to, args) => {
        if (to === 3) {
          const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
          return { term: 3, reply: { success: true, lastOffset: last } };
        }
        // Node 2 answers only when the test says so (an unanswered request = a lost message until it times out).
        return new Promise((resolve) => pending.push({ args, answer: (reply) => resolve({ term: 3, reply }) }));
      },
    });
    const tick = async () => {
      manual.callbacks[0].cb();
      await settle();
    };
    const ok = (lastOffset: number): AppendEntriesReply => ({ success: true, lastOffset });
    const conflict: AppendEntriesReply = { success: false, lastOffset: 0, conflictOffset: 1 };
    const peer2 = () => service.peerProgress().get(2);

    service.start();
    await consensus.onElectionTimeout();
    await settle();
    expect(consensus.roleInfo().ready).toBe(true); // NoOp at offset 3 committed with node 3
    expect(pending.map((p) => p.args.prevOffset)).toEqual([2]);

    // Unanswered: a propose-driven round adds nothing, but every heartbeat tick sends again, up to
    // rpcTimeout / heartbeat + 1 = 3 requests in flight.
    await service.replicateNow();
    await settle();
    expect(pending).toHaveLength(1);
    await tick();
    await tick();
    await tick();
    expect(pending.map((p) => p.args.prevOffset)).toEqual([2, 2, 2]);

    // Answers out of order: once node 2 acked offset 3, a late conflict for an older request is ignored.
    pending[1].answer(ok(3));
    await settle();
    pending[0].answer(conflict);
    pending[2].answer(ok(3));
    await settle();
    expect(peer2()).toEqual({ nextOffset: 4, matchOffset: 3 });

    // A failure whose prevOffset node 2 is already known to hold (matchOffset >= prevOffset) is stale too.
    await tick();
    await tick();
    expect(pending.slice(3).map((p) => p.args.prevOffset)).toEqual([3, 3]);
    pending[4].answer(ok(3));
    await settle();
    pending[3].answer(conflict);
    await settle();
    expect(peer2()).toEqual({ nextOffset: 4, matchOffset: 3 });
    expect(pending).toHaveLength(5); // no backtrack resend

    // A late success for a shorter batch does not pull nextOffset back.
    const sample = (seq: number): ProposedEntry<'CastVote'> => ({ type: 'CastVote', requestId: `req-hb-${seq}`, clientId: 'c1', clientSeq: seq, payload: { targetId: 'p2' } });
    const first = service.propose(sample(1));
    await settle();
    const second = service.propose(sample(2)); // node 2 still busy: no new request until the next tick
    await settle();
    await tick();
    expect(pending.slice(5).map((p) => p.args.entries.map((e) => e.offset))).toEqual([[4], [4, 5]]);
    pending[6].answer(ok(5));
    await settle();
    pending[5].answer(ok(4));
    await Promise.all([first, second]);
    await settle();
    expect(peer2()).toEqual({ nextOffset: 6, matchOffset: 5 });
    service.stop();
  });

  it('UT-M4-03-07 two failures for the same nextOffset: the later, shallower one does not undo the deeper backtrack', async () => {
    const pending: Array<{ args: AppendEntriesArgs; answer: (reply: AppendEntriesReply) => void }> = [];
    const { consensus, service, manual } = await createNode({
      selfId: 1,
      nodeIds: [1, 2, 3],
      initialTerm: 2,
      initialEntries: [makeEntry(1, 1), makeEntry(2, 1), makeEntry(3, 2), makeEntry(4, 2)],
      appendEntriesImpl: async (to, args) => {
        if (to === 3) {
          const last = args.entries.length > 0 ? args.entries[args.entries.length - 1].offset : args.prevOffset;
          return { term: 3, reply: { success: true, lastOffset: last } };
        }
        return new Promise((resolve) => pending.push({ args, answer: (reply) => resolve({ term: 3, reply }) }));
      },
    });
    service.start();
    await consensus.onElectionTimeout();
    await settle();
    manual.callbacks[0].cb(); // heartbeat while the first request to node 2 is unanswered
    await settle();
    expect(pending.map((p) => p.args.prevOffset)).toEqual([4, 4]);

    pending[0].answer({ success: false, lastOffset: 1, conflictOffset: 2 });
    await settle();
    expect(service.peerProgress().get(2)?.nextOffset).toBe(2);
    pending[1].answer({ success: false, lastOffset: 3, conflictOffset: 4 });
    await settle();
    expect(service.peerProgress().get(2)?.nextOffset).toBe(2);
    expect(pending.slice(2).map((p) => p.args.prevOffset)).toEqual([1]); // only the resend after the deep backtrack
    service.stop();
  });
});
