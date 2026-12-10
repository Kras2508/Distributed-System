import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ClusterConfig, type RawClusterConfig } from '../../../src/cluster/cluster-config';
import { ConsensusModule, type ElectionRpcStub, isLogAtLeastAsUpToDate } from '../../../src/cluster/consensus';
import { ElectionTimer, type TimerHandle, type TimerScheduler } from '../../../src/cluster/election-timer';
import { MetaStore, type FsOps, type MetaFileHandle } from '../../../src/cluster/meta-store';
import { QuorumTracker } from '../../../src/cluster/quorum-tracker';
import { LogStore } from '../../../src/replication/log-store';
import type { LogEntry, RoleInfo } from '../../../src/shared/ports/action-log.port';

function makeRawConfig(selfId = 1): { config: ClusterConfig; selfId: number } {
  const raw: RawClusterConfig = {
    heartbeatMs: 300,
    electionTimeoutMs: [1500, 3000],
    rpcTimeoutMs: 500,
    phaseDeadlineMs: { NIGHT: 30000, DAY: 60000 },
    nodes: [
      { id: 1, host: 'n1', wsPort: 3001, rpcPort: 4001, adminPort: 5001 },
      { id: 2, host: 'n2', wsPort: 3002, rpcPort: 4002, adminPort: 5002 },
      { id: 3, host: 'n3', wsPort: 3003, rpcPort: 4003, adminPort: 5003 },
      { id: 4, host: 'n4', wsPort: 3004, rpcPort: 4004, adminPort: 5004 },
      { id: 5, host: 'n5', wsPort: 3005, rpcPort: 4005, adminPort: 5005 },
    ],
  };
  return { config: ClusterConfig.fromObject(raw, selfId), selfId };
}

function makeLogEntry(offset: number, term: number): LogEntry<'NoOp'> {
  return {
    offset,
    term,
    type: 'NoOp',
    payload: {},
  };
}

function createFakeScheduler(): {
  scheduler: TimerScheduler;
  scheduledCount: () => number;
  clearedCount: () => number;
  /** Runs the most recently scheduled callback, as if its timeout expired. */
  fireLast: () => void;
} {
  let nextId = 1;
  let scheduled = 0;
  let cleared = 0;
  let last: (() => void) | null = null;
  return {
    scheduler: {
      setTimeout(cb: () => void): TimerHandle {
        scheduled += 1;
        last = cb;
        return nextId++;
      },
      clearTimeout(): void {
        cleared += 1;
      },
    },
    scheduledCount: () => scheduled,
    clearedCount: () => cleared,
    fireLast: () => last?.(),
  };
}

function createDeferredFsMock(): {
  fsOps: FsOps;
  syncCount: () => number;
  fsyncDirCount: () => number;
  enableSyncGate: () => () => void;
  getPersistedJson: () => string | null;
} {
  let storedFile: string | null = null;
  let tmpFile: string | null = null;
  let syncCalls = 0;
  let fsyncDirCalls = 0;
  let pendingGate: Promise<void> | null = null;

  const fsOps: FsOps = {
    async mkdir() {
      return undefined;
    },
    async readFile() {
      if (storedFile === null) {
        const err = new Error('ENOENT') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return storedFile;
    },
    async open(_filePath, _flags): Promise<MetaFileHandle> {
      let buffer = '';
      return {
        async writeFile(data) {
          buffer = data;
        },
        async sync() {
          syncCalls += 1;
          if (pendingGate) {
            await pendingGate;
          }
        },
        async close() {
          tmpFile = buffer;
        },
      };
    },
    async rename() {
      storedFile = tmpFile;
      tmpFile = null;
    },
    async fsyncDir() {
      fsyncDirCalls += 1;
    },
  };

  return {
    fsOps,
    syncCount: () => syncCalls,
    fsyncDirCount: () => fsyncDirCalls,
    enableSyncGate: () => {
      let release!: () => void;
      pendingGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        pendingGate = null;
        release();
      };
    },
    getPersistedJson: () => storedFile,
  };
}

describe('ConsensusModule RequestVote & Log Comparison', () => {
  const tempDirs: string[] = [];

  async function createHarness(opts?: { useMockFs?: boolean; selfId?: number }) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-consensus-'));
    tempDirs.push(dir);

    const { config } = makeRawConfig(opts?.selfId ?? 1);
    const mockFs = opts?.useMockFs ? createDeferredFsMock() : undefined;
    const meta = new MetaStore(dir, mockFs?.fsOps);
    await meta.load();

    const log = new LogStore(dir);
    await log.load();

    const fakeClock = createFakeScheduler();
    const timer = new ElectionTimer({
      minMs: 1500,
      maxMs: 3000,
      rng: () => 0.5,
      scheduler: fakeClock.scheduler,
    });

    const consensus = new ConsensusModule({ config, meta, log, timer });
    return { dir, config, meta, log, timer, fakeClock, mockFs, consensus };
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  describe('UT-M3-01 Vote rules & term transitions', () => {
    it('UT-M3-01-01 rejects stale term (< currentTerm), returns currentTerm without modifying votedFor or resetting timer', async () => {
      const { meta, timer, fakeClock, consensus } = await createHarness();
      await meta.save({ currentTerm: 5, votedFor: 2 });
      consensus.start();
      const scheduledBefore = fakeClock.scheduledCount();

      const changes: RoleInfo[] = [];
      consensus.onRoleChanged((info) => changes.push(info));

      const res = await consensus.handleRequestVote(4, {
        candidateId: 3,
        lastLogTerm: 10,
        lastLogOffset: 100,
      });

      expect(res).toEqual({ term: 5, reply: { granted: false } });
      expect(consensus.currentTerm()).toBe(5);
      expect(meta.votedFor).toBe(2);
      expect(fakeClock.scheduledCount()).toBe(scheduledBefore);
      expect(changes).toEqual([]);

      // The stale term alone must reject: votedFor is free (or already this candidate) and the log is up to date.
      for (const votedFor of [null, 3]) {
        await meta.save({ currentTerm: 5, votedFor });
        const stale = await consensus.handleRequestVote(4, { candidateId: 3, lastLogTerm: 10, lastLogOffset: 100 });
        expect(stale).toEqual({ term: 5, reply: { granted: false } });
        expect(meta.currentTerm).toBe(5);
        expect(meta.votedFor).toBe(votedFor);
      }
      expect(fakeClock.scheduledCount()).toBe(scheduledBefore);
      expect(changes).toEqual([]);
    });

    it('UT-M3-01-02 grants vote when votedFor is null, resets running timer, and awaits FsOps.sync() before resolving', async () => {
      const { meta, timer, fakeClock, mockFs, consensus } = await createHarness({ useMockFs: true });
      await meta.save({ currentTerm: 2, votedFor: null });
      consensus.start();
      const scheduledBefore = fakeClock.scheduledCount();
      const syncsBefore = mockFs!.syncCount();

      const releaseSync = mockFs!.enableSyncGate();
      let settled = false;

      const votePromise = consensus
        .handleRequestVote(2, {
          candidateId: 3,
          lastLogTerm: 0,
          lastLogOffset: 0,
        })
        .then((result) => {
          settled = true;
          return result;
        });

      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }

      expect(settled).toBe(false);
      expect(mockFs!.syncCount()).toBe(syncsBefore + 1);
      expect(fakeClock.scheduledCount()).toBe(scheduledBefore);

      releaseSync();
      const result = await votePromise;

      expect(settled).toBe(true);
      expect(result).toEqual({ term: 2, reply: { granted: true } });
      expect(meta.votedFor).toBe(3);
      expect(JSON.parse(mockFs!.getPersistedJson()!)).toEqual({
        currentTerm: 2,
        votedFor: 3,
        commitOffset: 0,
      });
      expect(fakeClock.scheduledCount()).toBe(scheduledBefore + 1);
      expect(fakeClock.clearedCount()).toBe(1);
    });

    it('UT-M3-01-06 a timeout that fires while a granted vote is being persisted is stale and starts no election', async () => {
      const { meta, fakeClock, mockFs, consensus } = await createHarness({ useMockFs: true });
      await meta.save({ currentTerm: 2, votedFor: null });
      consensus.start();
      const scheduledBefore = fakeClock.scheduledCount();

      const releaseSync = mockFs!.enableSyncGate();
      const vote = consensus.handleRequestVote(2, { candidateId: 3, lastLogTerm: 0, lastLogOffset: 0 });
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
      // The timer expires while the vote holds the mutex: onElectionTimeout queues behind it.
      fakeClock.fireLast();
      releaseSync();
      expect((await vote).reply).toEqual({ granted: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(consensus.roleInfo()).toMatchObject({ role: 'BACKUP', term: 2 });
      expect(meta.votedFor).toBe(3);
      // Re-armed by the vote and again by the stale timeout, so the node still times out later.
      expect(fakeClock.scheduledCount()).toBe(scheduledBefore + 2);
    });

    it('UT-M3-01-03 rejects a second different candidate in the same term and idempotently grants the same candidate', async () => {
      const { meta, timer, fakeClock, consensus } = await createHarness();
      await meta.save({ currentTerm: 3, votedFor: null });
      consensus.start();

      const first = await consensus.handleRequestVote(3, {
        candidateId: 2,
        lastLogTerm: 0,
        lastLogOffset: 0,
      });
      expect(first).toEqual({ term: 3, reply: { granted: true } });
      expect(meta.votedFor).toBe(2);

      const scheduledAfterFirst = fakeClock.scheduledCount();
      const second = await consensus.handleRequestVote(3, {
        candidateId: 4,
        lastLogTerm: 0,
        lastLogOffset: 0,
      });
      expect(second).toEqual({ term: 3, reply: { granted: false } });
      expect(meta.votedFor).toBe(2);
      expect(fakeClock.scheduledCount()).toBe(scheduledAfterFirst);

      const retrySame = await consensus.handleRequestVote(3, {
        candidateId: 2,
        lastLogTerm: 0,
        lastLogOffset: 0,
      });
      expect(retrySame).toEqual({ term: 3, reply: { granted: true } });
      expect(meta.votedFor).toBe(2);
      expect(fakeClock.scheduledCount()).toBe(scheduledAfterFirst + 1);
    });

    it('UT-M3-01-04 serializes concurrent handleRequestVote calls in the same term so at most one vote is granted', async () => {
      const { meta, mockFs, consensus } = await createHarness({ useMockFs: true });
      await meta.save({ currentTerm: 4, votedFor: null });

      const releaseFirstSync = mockFs!.enableSyncGate();
      const p1 = consensus.handleRequestVote(4, {
        candidateId: 2,
        lastLogTerm: 0,
        lastLogOffset: 0,
      });
      const p2 = consensus.handleRequestVote(4, {
        candidateId: 5,
        lastLogTerm: 0,
        lastLogOffset: 0,
      });

      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
      // Second call must wait behind voteMutex before calling save/sync.
      expect(mockFs!.syncCount()).toBe(2);

      releaseFirstSync();
      const [r1, r2] = await Promise.all([p1, p2]);

      const grantedCount = [r1.reply.granted, r2.reply.granted].filter(Boolean).length;
      expect(grantedCount).toBe(1);
      expect(r1).toEqual({ term: 4, reply: { granted: true } });
      expect(r2).toEqual({ term: 4, reply: { granted: false } });
      expect(meta.votedFor).toBe(2);
    });

    it('UT-M3-01-05 higher term steps down to BACKUP, clears votedFor, fsyncs, emits onRoleChanged, and evaluates candidate in new term', async () => {
      const { meta, log, mockFs, consensus } = await createHarness({ useMockFs: true });
      await meta.save({ currentTerm: 2, votedFor: 3 });
      await log.append([makeLogEntry(1, 2)]);

      const roleEvents: RoleInfo[] = [];
      consensus.onRoleChanged((info) => roleEvents.push(info));

      const syncBefore = mockFs!.syncCount();
      const fsyncDirBefore = mockFs!.fsyncDirCount();

      // Candidate 4 has higher term (5) and an up-to-date log: steps down, clears votedFor, then votes for 4.
      const grantedRes = await consensus.handleRequestVote(5, {
        candidateId: 4,
        lastLogTerm: 2,
        lastLogOffset: 1,
      });

      expect(grantedRes).toEqual({ term: 5, reply: { granted: true } });
      expect(consensus.currentTerm()).toBe(5);
      expect(meta.votedFor).toBe(4);
      expect(consensus.roleInfo()).toEqual({
        role: 'BACKUP',
        term: 5,
        leaderId: null,
        ready: false,
      });
      expect(roleEvents).toEqual([
        { role: 'BACKUP', term: 5, leaderId: null, ready: false },
      ]);
      // Two saves: once for (term=5, votedFor=null) step-down, once for (term=5, votedFor=4) grant.
      expect(mockFs!.syncCount()).toBe(syncBefore + 2);
      expect(mockFs!.fsyncDirCount()).toBe(fsyncDirBefore + 2);

      // Candidate 2 has even higher term (6) but stale log: still steps down & clears votedFor, then rejects.
      const rejectedRes = await consensus.handleRequestVote(6, {
        candidateId: 2,
        lastLogTerm: 1,
        lastLogOffset: 5,
      });

      expect(rejectedRes).toEqual({ term: 6, reply: { granted: false } });
      expect(consensus.currentTerm()).toBe(6);
      expect(meta.votedFor).toBeNull();
      expect(roleEvents).toEqual([
        { role: 'BACKUP', term: 5, leaderId: null, ready: false },
        { role: 'BACKUP', term: 6, leaderId: null, ready: false },
      ]);
      expect(JSON.parse(mockFs!.getPersistedJson()!)).toEqual({
        currentTerm: 6,
        votedFor: null,
        commitOffset: 0,
      });

      // Verify onHigherTerm directly as well.
      expect(await consensus.onHigherTerm(6)).toBe(false);
      expect(await consensus.onHigherTerm(7)).toBe(true);
      expect(consensus.currentTerm()).toBe(7);
      expect(meta.votedFor).toBeNull();
      expect(roleEvents).toHaveLength(3);
    });
  });

  describe('UT-M3-02 Log up-to-date comparison', () => {
    it('UT-M3-02-01 higher lastLogTerm wins over longer lastLogOffset with lower term', async () => {
      const { meta, log, consensus } = await createHarness();
      await meta.save({ currentTerm: 3, votedFor: null });
      await log.append([
        makeLogEntry(1, 1),
        makeLogEntry(2, 1),
        makeLogEntry(3, 1),
        makeLogEntry(4, 1),
      ]);

      expect(isLogAtLeastAsUpToDate(2, 1, 1, 4)).toBe(true);

      const res = await consensus.handleRequestVote(3, {
        candidateId: 2,
        lastLogTerm: 2,
        lastLogOffset: 1,
      });
      expect(res).toEqual({ term: 3, reply: { granted: true } });
    });

    it('UT-M3-02-02 lower lastLogTerm is rejected even with longer lastLogOffset', async () => {
      const { meta, log, consensus } = await createHarness();
      await meta.save({ currentTerm: 3, votedFor: null });
      await log.append([makeLogEntry(1, 3)]);

      expect(isLogAtLeastAsUpToDate(2, 100, 3, 1)).toBe(false);

      const res = await consensus.handleRequestVote(3, {
        candidateId: 2,
        lastLogTerm: 2,
        lastLogOffset: 100,
      });
      expect(res).toEqual({ term: 3, reply: { granted: false } });
      expect(meta.votedFor).toBeNull();
    });

    it('UT-M3-02-03 equal lastLogTerm grants when lastLogOffset >= myLastOffset and rejects when < myLastOffset', async () => {
      const { meta, log, consensus } = await createHarness();
      await meta.save({ currentTerm: 3, votedFor: null });
      await log.append([makeLogEntry(1, 2), makeLogEntry(2, 2)]);

      expect(isLogAtLeastAsUpToDate(2, 1, 2, 2)).toBe(false);
      expect(isLogAtLeastAsUpToDate(2, 3, 2, 2)).toBe(true);

      const stale = await consensus.handleRequestVote(3, {
        candidateId: 2,
        lastLogTerm: 2,
        lastLogOffset: 1,
      });
      expect(stale).toEqual({ term: 3, reply: { granted: false } });
      expect(meta.votedFor).toBeNull();

      const longer = await consensus.handleRequestVote(3, {
        candidateId: 3,
        lastLogTerm: 2,
        lastLogOffset: 3,
      });
      expect(longer).toEqual({ term: 3, reply: { granted: true } });
      expect(meta.votedFor).toBe(3);
    });

    it('UT-M3-02-04 exact equal (lastLogTerm, lastLogOffset) is granted', async () => {
      const { meta, log, consensus } = await createHarness();
      await meta.save({ currentTerm: 3, votedFor: null });
      await log.append([makeLogEntry(1, 2), makeLogEntry(2, 3)]);

      expect(isLogAtLeastAsUpToDate(3, 2, 3, 2)).toBe(true);

      const res = await consensus.handleRequestVote(3, {
        candidateId: 4,
        lastLogTerm: 3,
        lastLogOffset: 2,
      });
      expect(res).toEqual({ term: 3, reply: { granted: true } });
      expect(meta.votedFor).toBe(4);
    });
  });

  describe('UT-M3-04 QuorumTracker, Election & Check-Quorum', () => {
    it('UT-M3-04-21 QuorumTracker tracks recordHeard, hasQuorum across window, reset, and peerStatuses', () => {
      let nowMs = 1000;
      const tracker = new QuorumTracker([2, 3, 4, 5], () => nowMs);

      expect(tracker.hasQuorum(3, 2000)).toBe(false);
      expect(tracker.lastHeardMs(2)).toBe(0);
      expect(tracker.peerStatuses(1000)).toEqual([
        { nodeId: 2, status: 'suspected', lastHeardMs: 0 },
        { nodeId: 3, status: 'suspected', lastHeardMs: 0 },
        { nodeId: 4, status: 'suspected', lastHeardMs: 0 },
        { nodeId: 5, status: 'suspected', lastHeardMs: 0 },
      ]);

      tracker.recordHeard(2);
      tracker.recordHeard(999); // unknown peer ignored
      nowMs = 1500;
      tracker.recordHeard(3);
      nowMs = 2000;

      expect(tracker.lastHeardMs(2)).toBe(1000);
      expect(tracker.lastHeardMs(999)).toBe(0);
      expect(tracker.hasQuorum(3, 2000)).toBe(true);
      expect(tracker.peerStatuses(600)).toEqual([
        { nodeId: 2, status: 'suspected', lastHeardMs: 1000 },
        { nodeId: 3, status: 'alive', lastHeardMs: 1500 },
        { nodeId: 4, status: 'suspected', lastHeardMs: 0 },
        { nodeId: 5, status: 'suspected', lastHeardMs: 0 },
      ]);

      nowMs = 3200;
      // Peer 2 heard at 1000 < (3200 - 2000 = 1200) -> only self + peer 3 = 2 < 3.
      expect(tracker.hasQuorum(3, 2000)).toBe(false);

      tracker.reset(4000);
      expect(tracker.lastHeardMs(2)).toBe(0);
      expect(tracker.lastHeardMs(3)).toBe(0);
      tracker.recordHeard(2, 3500); // older than startedAt=4000
      tracker.recordHeard(3, 4100);
      nowMs = 4200;
      expect(tracker.hasQuorum(3, 2000)).toBe(false);

      // Clock starting at 0 still counts recordHeard at t=0.
      let zeroClock = 0;
      const zeroTracker = new QuorumTracker([2, 3], () => zeroClock);
      zeroTracker.recordHeard(2, 0);
      expect(zeroTracker.hasQuorum(2, 1500)).toBe(true);
      expect(zeroTracker.peerStatuses(1500)[0]).toEqual({ nodeId: 2, status: 'alive', lastHeardMs: 0 });
      zeroClock = 2000;
      expect(zeroTracker.hasQuorum(2, 1500)).toBe(false);
    });

    it('UT-M3-04-22 GM stays GM when majority responds within window and steps down with onRoleChanged on missed quorum', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1000);
      try {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-quorum-'));
        tempDirs.push(dir);
        const { config } = makeRawConfig(1);
        const mockFs = createDeferredFsMock();
        const meta = new MetaStore(dir, mockFs.fsOps);
        await meta.load();
        const log = new LogStore(dir, mockFs.fsOps);
        await log.load();

        const quorumTracker = new QuorumTracker(
          config.peers.map((p) => p.id),
          () => Date.now(),
        );
        const electionStub: ElectionRpcStub = {
          requestVote: jest.fn(async () => ({ term: 1, reply: { granted: true } })),
        };
        const timer = new ElectionTimer({ minMs: 1500, maxMs: 3000, rng: () => 0 });
        expect(timer.currentTimeoutMs()).toBeNull();

        const consensus = new ConsensusModule({
          config,
          meta,
          log,
          timer,
          electionStub,
          quorumTracker,
          now: () => Date.now(),
        });

        const events: RoleInfo[] = [];
        consensus.onRoleChanged((info) => events.push(info));

        consensus.start();
        const initialWindow = timer.currentTimeoutMs()!;
        expect(initialWindow).toBeGreaterThanOrEqual(1500);
        expect(initialWindow).toBeLessThanOrEqual(3000);

        // Advance to first election timeout -> wins election and becomes GM.
        await jest.advanceTimersByTimeAsync(initialWindow);
        expect(consensus.roleInfo()).toEqual({ role: 'GM', term: 1, leaderId: 1, ready: false });

        consensus.setReady(true);
        expect(consensus.roleInfo().ready).toBe(true);

        // Majority (peers 2 & 3) respond before the GM's check-quorum window expires.
        await jest.advanceTimersByTimeAsync(500);
        quorumTracker.recordHeard(2);
        quorumTracker.recordHeard(3);
        await jest.advanceTimersByTimeAsync(1000);

        expect(consensus.roleInfo().role).toBe('GM');
        expect(consensus.roleInfo().ready).toBe(true);

        // Advance one full window without any peer responses -> GM steps down to BACKUP.
        await jest.advanceTimersByTimeAsync(1500);
        expect(consensus.roleInfo()).toEqual({ role: 'BACKUP', term: 1, leaderId: null, ready: false });
        expect(events).toEqual([
          { role: 'CANDIDATE', term: 1, leaderId: null, ready: false },
          { role: 'GM', term: 1, leaderId: 1, ready: false },
          { role: 'GM', term: 1, leaderId: 1, ready: true },
          { role: 'BACKUP', term: 1, leaderId: null, ready: false },
        ]);

        consensus.stop();
      } finally {
        jest.useRealTimers();
      }
    });

    it('UT-M3-04-25 a ready GM seeing a higher term drops to BACKUP before the new term is persisted', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(1000);
      try {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-gm-stepdown-'));
        tempDirs.push(dir);
        const { config } = makeRawConfig(1);
        const mockFs = createDeferredFsMock();
        const meta = new MetaStore(dir, mockFs.fsOps);
        await meta.load();
        const log = new LogStore(dir, mockFs.fsOps);
        await log.load();
        const electionStub: ElectionRpcStub = {
          requestVote: jest.fn(async () => ({ term: 1, reply: { granted: true } })),
        };
        const timer = new ElectionTimer({ minMs: 1500, maxMs: 3000, rng: () => 0 });
        const consensus = new ConsensusModule({ config, meta, log, timer, electionStub });

        consensus.start();
        await jest.advanceTimersByTimeAsync(timer.currentTimeoutMs()!);
        consensus.setReady(true);
        expect(consensus.roleInfo()).toEqual({ role: 'GM', term: 1, leaderId: 1, ready: true });

        const events: RoleInfo[] = [];
        consensus.onRoleChanged((info) => events.push(info));
        const releaseSync = mockFs.enableSyncGate();
        const stepping = consensus.onHigherTerm(7);
        for (let i = 0; i < 10; i++) await Promise.resolve();

        // Mid-persist: no longer GM or ready, and a late setReady(true) cannot revive readiness.
        expect(consensus.roleInfo()).toMatchObject({ role: 'BACKUP', leaderId: null, ready: false });
        consensus.setReady(true);
        expect(consensus.roleInfo().ready).toBe(false);
        expect(events).toEqual([]);

        releaseSync();
        await expect(stepping).resolves.toBe(true);
        expect(consensus.roleInfo()).toEqual({ role: 'BACKUP', term: 7, leaderId: null, ready: false });
        expect(meta.votedFor).toBeNull();
        expect(events).toEqual([{ role: 'BACKUP', term: 7, leaderId: null, ready: false }]);
        // The election timer keeps running, so the demoted node can still stand for election.
        expect(timer.isRunning()).toBe(true);
        consensus.stop();
      } finally {
        jest.useRealTimers();
      }
    });

    it('UT-M3-04-23 candidate saves term/votedFor before sending RequestVote and only counts matching-term granted replies', async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-vote-count-'));
      tempDirs.push(dir);
      const { config } = makeRawConfig(1);
      const mockFs = createDeferredFsMock();
      const meta = new MetaStore(dir, mockFs.fsOps);
      await meta.load();
      const log = new LogStore(dir, mockFs.fsOps);
      await log.load();

      const callOrder: string[] = [];
      let round = 1;
      const electionStub: ElectionRpcStub = {
        requestVote: jest.fn(async (to) => {
          callOrder.push(`rpc:${to}:persisted=${mockFs.getPersistedJson()}`);
          if (round === 1) {
            if (to === 2) return { term: 0, reply: { granted: true } }; // stale term ignored
            if (to === 3) return { term: 1, reply: { granted: false } }; // rejected
            if (to === 4) return { term: 1, reply: { granted: true } }; // valid grant (1+1=2 < 3)
            throw new Error('timeout');
          }
          return { term: 2, reply: { granted: true } };
        }),
      };

      const fakeClock = createFakeScheduler();
      const timer = new ElectionTimer({ minMs: 1500, maxMs: 3000, rng: () => 0.5, scheduler: fakeClock.scheduler });
      const consensus = new ConsensusModule({ config, meta, log, timer, electionStub });

      await consensus.onElectionTimeout();
      expect(callOrder.length).toBe(4);
      expect(callOrder[0]).toContain('"currentTerm":1,"votedFor":1');
      expect(consensus.roleInfo()).toEqual({ role: 'CANDIDATE', term: 1, leaderId: null, ready: false });

      round = 2;
      await consensus.onElectionTimeout();
      expect(consensus.roleInfo()).toEqual({ role: 'GM', term: 2, leaderId: 1, ready: false });
    });

    it('UT-M3-04-24 candidate steps down on higher-term reply or acknowledgeLeader, and stop() halts timeouts', async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-stepdown-'));
      tempDirs.push(dir);
      const { config } = makeRawConfig(1);
      const mockFs = createDeferredFsMock();
      const meta = new MetaStore(dir, mockFs.fsOps);
      await meta.load();
      const log = new LogStore(dir, mockFs.fsOps);
      await log.load();

      let replyTerm = 4;
      const electionStub: ElectionRpcStub = {
        requestVote: jest.fn(async () => ({ term: replyTerm, reply: { granted: false } })),
      };
      const fakeClock = createFakeScheduler();
      const timer = new ElectionTimer({ minMs: 1500, maxMs: 3000, rng: () => 0.5, scheduler: fakeClock.scheduler });
      const consensus = new ConsensusModule({ config, meta, log, timer, electionStub });

      // Higher-term RequestVote reply steps candidate down to BACKUP.
      await consensus.onElectionTimeout();
      expect(consensus.roleInfo()).toEqual({ role: 'BACKUP', term: 4, leaderId: null, ready: false });
      expect(meta.votedFor).toBeNull();

      // Next timeout starts term 5 as CANDIDATE; peer replies in term 5 with granted: false -> stays CANDIDATE.
      replyTerm = 5;
      consensus.start();
      await consensus.onElectionTimeout();
      expect(consensus.roleInfo().role).toBe('CANDIDATE');
      expect(consensus.currentTerm()).toBe(5);

      // Stale acknowledgeLeader is rejected.
      expect(await consensus.acknowledgeLeader(2, 4)).toBe(false);
      expect(consensus.roleInfo().role).toBe('CANDIDATE');

      // Valid same-term acknowledgeLeader steps CANDIDATE down to BACKUP with leaderId=3.
      expect(await consensus.acknowledgeLeader(3, 5)).toBe(true);
      expect(consensus.roleInfo()).toEqual({ role: 'BACKUP', term: 5, leaderId: 3, ready: false });

      // Higher-term acknowledgeLeader advances term and updates leaderId.
      expect(await consensus.acknowledgeLeader(5, 7)).toBe(true);
      expect(consensus.roleInfo()).toEqual({ role: 'BACKUP', term: 7, leaderId: 5, ready: false });

      // stop() suppresses onElectionTimeout().
      consensus.stop();
      await consensus.onElectionTimeout();
      expect(consensus.currentTerm()).toBe(7);

      // Single-node cluster becomes GM immediately on election timeout.
      const singleCfg = ClusterConfig.fromObject(
        {
          heartbeatMs: 300,
          electionTimeoutMs: [1500, 3000],
          rpcTimeoutMs: 500,
          phaseDeadlineMs: { NIGHT: 30000, DAY: 60000 },
          nodes: [{ id: 1, host: 'n1', wsPort: 3001, rpcPort: 4001, adminPort: 5001 }],
        },
        1,
      );
      const singleMeta = new MetaStore(dir, createDeferredFsMock().fsOps);
      await singleMeta.load();
      const singleLog = new LogStore(dir, createDeferredFsMock().fsOps);
      await singleLog.load();
      const singleTimer = new ElectionTimer({ minMs: 1500, maxMs: 3000, rng: () => 0.5, scheduler: fakeClock.scheduler });
      const singleConsensus = new ConsensusModule({
        config: singleCfg,
        meta: singleMeta,
        log: singleLog,
        timer: singleTimer,
      });
      await singleConsensus.onElectionTimeout();
      expect(singleConsensus.roleInfo()).toEqual({ role: 'GM', term: 1, leaderId: 1, ready: false });
    });
  });
});
