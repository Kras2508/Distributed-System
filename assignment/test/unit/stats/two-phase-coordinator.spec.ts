/**
 * UT-M6-03: 2PC with the Stats service (docs/07 §7.10, docs/10). Owner: Kras.
 * Every party votes YES → COMMIT; a NO or a timeout → ABORT; a coordinator restart reads the decision back from the log.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../../../src/bootstrap/app';
import type { Core } from '../../../src/bootstrap/core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeActionLog } from '../../../src/replication/fake-action-log';
import { FileStatsStore } from '../../../src/stats/file-store';
import { type GameResult, StatsParticipant, type StatsData, type StatsStore } from '../../../src/stats/stats-participant';
import { type StatsClient, TwoPhaseCoordinator, txIdOf } from '../../../src/stats/two-phase-coordinator';

function memStore(initial: StatsData | null = null): StatsStore & { saves: number; data: StatsData | null } {
  const s = {
    saves: 0,
    data: initial,
    load: async () => (s.data ? structuredClone(s.data) : null),
    save: async (d: StatsData) => {
      s.saves += 1;
      s.data = structuredClone(d);
    },
  };
  return s;
}

/** Client wired straight to a participant, with optional faults. */
function client(p: StatsParticipant, faults: { prepareTimeout?: boolean; decideFailures?: number } = {}) {
  const calls = { prepare: 0, decide: [] as string[] };
  let failuresLeft = faults.decideFailures ?? 0;
  const c: StatsClient = {
    prepare: async (txId, result) => {
      calls.prepare += 1;
      if (faults.prepareTimeout) return null;
      return p.prepare(txId, result);
    },
    decide: async (txId, decision) => {
      calls.decide.push(decision);
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        return false;
      }
      await p.decide(txId, decision);
      return true;
    },
  };
  return { c, calls };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
const types = (log: FakeActionLog) => log.entries().map((e) => e.type);
const decisions = (log: FakeActionLog) => log.entries().filter((e) => e.type === 'StatsTxDecision').map((e) => (e.payload as { decision: string }).decision);

async function endGame(log: FakeActionLog): Promise<string> {
  const { offset } = await log.propose({ type: 'GameEnded', payload: { winner: 'VILLAGERS' } });
  await settle();
  return txIdOf(offset);
}

describe('UT-M6-03 two-phase commit with Stats', () => {
  it('UT-M6-03 every party votes YES → decision COMMIT is logged, sent, and the result is committed at Stats', async () => {
    const log = new FakeActionLog();
    const store = memStore();
    const stats = new StatsParticipant(store);
    const { c } = client(stats);
    new TwoPhaseCoordinator({ actionLog: log, stats: c, sleep: async () => undefined }).attach();
    const txId = await endGame(log);
    expect(types(log).slice(-4)).toEqual(['GameEnded', 'StatsTxPrepare', 'StatsTxDecision', 'StatsTxDone']);
    expect(decisions(log)).toEqual(['COMMIT']);
    const data = await stats.snapshot();
    expect(data.committed[txId]).toEqual<GameResult>({ winner: 'VILLAGERS', gameEndedOffset: 2 });
    expect(data.pending).toEqual({});
  });

  it('UT-M6-03 Stats votes NO (--reject) → ABORT, nothing committed at Stats', async () => {
    const log = new FakeActionLog();
    const stats = new StatsParticipant(memStore(), { reject: true });
    new TwoPhaseCoordinator({ actionLog: log, stats: client(stats).c, sleep: async () => undefined }).attach();
    const txId = await endGame(log);
    expect(decisions(log)).toEqual(['ABORT']);
    expect(types(log).at(-1)).toBe('StatsTxDone');
    const data = await stats.snapshot();
    expect(data.committed).toEqual({});
    expect(data.aborted).toEqual([txId]);
  });

  it('UT-M6-03 PREPARE times out → ABORT; the participant drops what it may have prepared', async () => {
    const log = new FakeActionLog();
    const stats = new StatsParticipant(memStore());
    const { c, calls } = client(stats, { prepareTimeout: true });
    new TwoPhaseCoordinator({ actionLog: log, stats: c, sleep: async () => undefined }).attach();
    await endGame(log);
    expect(decisions(log)).toEqual(['ABORT']);
    expect(calls.decide).toEqual(['ABORT']);
    expect((await stats.snapshot()).committed).toEqual({});
  });

  it('UT-M6-03 Stats unreachable after the decision → the decision is resent until acked, logged once', async () => {
    const log = new FakeActionLog();
    const stats = new StatsParticipant(memStore());
    const { c, calls } = client(stats, { decideFailures: 2 });
    new TwoPhaseCoordinator({ actionLog: log, stats: c, sleep: async () => undefined }).attach();
    const txId = await endGame(log);
    expect(calls.decide).toEqual(['COMMIT', 'COMMIT', 'COMMIT']);
    expect(decisions(log)).toEqual(['COMMIT']);
    expect(types(log).filter((t) => t === 'StatsTxDone')).toHaveLength(1);
    expect((await stats.snapshot()).committed[txId]).toBeDefined();
  });

  it('UT-M6-03 coordinator restart: a new GM reads Decision COMMIT from the log and finishes (no new vote, no second decision)', async () => {
    // The old GM (node 1) logged GameEnded, Prepare and Decision COMMIT, Stats prepared, then the GM crashed.
    const store = memStore();
    const stats = new StatsParticipant(store);
    const txId = txIdOf(1);
    await stats.prepare(txId, { winner: 'WOLVES', gameEndedOffset: 1 });
    const log = new FakeActionLog({ nodeId: 2, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } });
    log.replicateCommitted({ type: 'GameEnded', payload: { winner: 'WOLVES' } }, 1, 1);
    log.replicateCommitted({ type: 'StatsTxPrepare', payload: { txId } }, 1, 1);
    log.replicateCommitted({ type: 'StatsTxDecision', payload: { txId, decision: 'COMMIT' } }, 1, 1);

    const restarted = new StatsParticipant(store); // Stats itself restarted too: reads its file back
    const { c, calls } = client(restarted);
    const coord = new TwoPhaseCoordinator({ actionLog: log, stats: c, sleep: async () => undefined });
    coord.attach();
    await settle();
    expect(calls.decide).toEqual([]); // a backup never talks to Stats

    log.setRole({ role: 'GM', term: 2, ready: true }); // node 2 wins the election, NoOp committed
    await settle();
    expect(calls.prepare).toBe(0);
    expect(calls.decide).toEqual(['COMMIT']);
    expect(decisions(log)).toEqual(['COMMIT']);
    expect(types(log).at(-1)).toBe('StatsTxDone');
    expect(coord.status()[txId]).toEqual({ decision: 'COMMIT', done: true });
    expect((await restarted.snapshot()).committed[txId]).toEqual({ winner: 'WOLVES', gameEndedOffset: 1 });
  });

  it('UT-M6-03 participant: durable before voting, idempotent PREPARE and decision, abort after commit is ignored', async () => {
    const store = memStore();
    const p = new StatsParticipant(store);
    const r: GameResult = { winner: 'VILLAGERS', gameEndedOffset: 7 };
    expect(await p.prepare('t1', r)).toBe('VOTE-COMMIT');
    expect(store.data!.pending.t1).toEqual(r); // saved before the vote returned
    expect(await p.prepare('t1', r)).toBe('VOTE-COMMIT');
    await p.decide('t1', 'COMMIT');
    await p.decide('t1', 'COMMIT');
    await p.decide('t1', 'ABORT');
    expect(await p.prepare('t1', r)).toBe('VOTE-COMMIT');
    expect(await p.snapshot()).toEqual({ pending: {}, committed: { t1: r }, aborted: [] });

    await p.decide('t2', 'ABORT'); // abort without prepare (prepare timed out before reaching Stats)
    expect(await p.prepare('t2', r)).toBe('VOTE-ABORT');
    expect((await p.snapshot()).aborted).toEqual(['t2']);
  });
});

describe('UT-M6-03 Stats file store', () => {
  it('UT-M6-03 file store: missing file → null, save then load round-trips, a new participant reads it back', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wolfnet-stats-'));
    try {
      const store = new FileStatsStore(join(dir, 'stats-data.json'));
      expect(await store.load()).toBeNull();
      await new StatsParticipant(store).prepare('t1', { winner: 'WOLVES', gameEndedOffset: 3 });
      const again = new StatsParticipant(new FileStatsStore(join(dir, 'stats-data.json')));
      await again.decide('t1', 'COMMIT');
      expect((await again.snapshot()).committed.t1).toEqual({ winner: 'WOLVES', gameEndedOffset: 3 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe('createApp wiring (KR-10a): the GM runs 2PC with opts.stats ?? core.stats', () => {
    /** The minimal Core createApp needs, over a FakeActionLog (as the CT-07 reference run does). */
    const coreWith = (log: FakeActionLog, stats?: StatsClient) =>
      ({
        actionLog: log,
        snapshots: { save: async () => undefined, load: async () => null },
        forward: { forward: async () => ({ ok: false, reason: 'NOT_LEADER' }), whoIsGM: async () => null },
        peers: [],
        status: () => ({ lamport: 0 }),
        stop: async () => undefined,
        ...(stats ? { stats } : {}),
      }) as unknown as Core;

    it('UT-M6-03 core.stats only (cluster.json has a `stats` entry) → a finished game is committed at Stats', async () => {
      const log = new FakeActionLog();
      const stats = new StatsParticipant(memStore());
      const { c, calls } = client(stats);
      const app = createApp(1, { listen: false });
      await app.attach(coreWith(log, c));
      const txId = await endGame(log);
      expect(calls.prepare).toBe(1);
      expect(decisions(log)).toEqual(['COMMIT']);
      expect((await stats.snapshot()).committed[txId]).toBeDefined();
      await app.stop();
    });

    it('UT-M6-03 opts.stats overrides core.stats; no client at all → no 2PC entries', async () => {
      const log = new FakeActionLog();
      const fromCore = client(new StatsParticipant(memStore()));
      const fromOpts = client(new StatsParticipant(memStore()));
      const app = createApp(1, { listen: false, stats: fromOpts.c });
      await app.attach(coreWith(log, fromCore.c));
      await endGame(log);
      expect(fromOpts.calls.prepare).toBe(1);
      expect(fromCore.calls.prepare).toBe(0);
      await app.stop();

      const bare = new FakeActionLog();
      const plain = createApp(1, { listen: false });
      await plain.attach(coreWith(bare));
      await endGame(bare);
      expect(types(bare)).not.toContain('StatsTxPrepare');
      await plain.stop();
    });
  });
});
