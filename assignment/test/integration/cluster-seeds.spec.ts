/**
 * QB-09b: CT-01…06 of docs/10 on the ClusterHarness (5 nodes, simulated time), each over 50 seeds, with the 4
 * invariants checked after every simulated step (`checkEveryStep`). A failure names its seed, so
 * `new ClusterHarness({ seed })` replays it exactly.
 */
import type { NodeId } from '../../src/shared/types/envelope';
import { ClusterHarness, type HarnessNode } from './cluster-harness';

jest.setTimeout(60_000);

const SEEDS = Array.from({ length: 50 }, (_, i) => i + 1);
const ALL: NodeId[] = [1, 2, 3, 4, 5];

/** Runs `scenario` once per seed on a fresh 5-node harness; the error message carries the seed. */
async function forEachSeed(scenario: (h: ClusterHarness, seed: number) => Promise<void>): Promise<void> {
  for (const seed of SEEDS) {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);
    const h = new ClusterHarness({ n: 5, seed, checkEveryStep: true });
    try {
      await h.start();
      await scenario(h, seed);
      h.assertInvariants();
    } catch (err) {
      throw new Error(`seed ${seed}: ${(err as Error).message}`);
    } finally {
      await h.stop();
      jest.useRealTimers();
    }
  }
}

const noOp = () => ({ type: 'NoOp' as const, payload: {} });
const live = (h: ClusterHarness): HarnessNode[] => ALL.map((id) => h.node(id)).filter((n) => n.alive);
const gmCount = (h: ClusterHarness): number => live(h).filter((n) => n.consensus.roleInfo().role === 'GM').length;
const entryKey = (n: HarnessNode, offset: number): string => {
  const e = n.log.get(offset);
  return e ? `${e.term}/${e.type}/${e.requestId ?? ''}` : 'missing';
};

/**
 * Advances until a GM is up and every live node has applied the GM's whole commitOffset (at most 5 s of simulated
 * time), then checks that every live node holds the same log up to it.
 */
async function expectConverged(h: ClusterHarness): Promise<void> {
  const done = () => {
    const gm = h.leader();
    return gm !== null && live(h).every((n) => n.replication.lastApplied() === gm.replication.commitOffset());
  };
  for (let waited = 0; !done() && waited < 5000; waited += 100) await h.advance(100);
  const gm = h.leader()!;
  expect(gm).not.toBeNull();
  const commit = gm.replication.commitOffset();
  for (const n of live(h)) {
    expect(n.replication.lastApplied()).toBe(commit);
    for (let k = 1; k <= commit; k += 1) expect(entryKey(n, k)).toBe(entryKey(gm, k));
  }
}

describe('QB-09b CT-01…06 over 50 seeds on the ClusterHarness (invariants after every step)', () => {
  afterEach(() => jest.useRealTimers());

  it('CT-01-21 starting 5 nodes gives exactly 1 GM within 5 s, and every node ends in its term (50 seeds)', async () => {
    await forEachSeed(async (h) => {
      const gm = await h.waitForLeader(5000);
      await h.advance(400); // one heartbeat round
      expect(gmCount(h)).toBe(1);
      const { term } = gm.consensus.roleInfo();
      for (const n of live(h)) expect(n.consensus.roleInfo()).toMatchObject({ term, leaderId: gm.id });
    });
  });

  it('CT-02-21 killing the GM gives a new GM within 5 s of simulated time in a higher term, with every committed entry kept (50 seeds)', async () => {
    await forEachSeed(async (h) => {
      const before = await h.waitForLeader(5000);
      const offsets: number[] = [];
      for (let i = 0; i < 3; i += 1) offsets.push(await h.proposeCommitted(noOp()));
      const committedKeys = offsets.map((o) => entryKey(before, o));
      const oldTerm = before.consensus.currentTerm();

      await h.kill(before.id);
      const after = await h.waitForLeader(5000);
      expect(after.id).not.toBe(before.id);
      expect(after.consensus.currentTerm()).toBeGreaterThan(oldTerm);
      offsets.forEach((o, i) => expect(entryKey(after, o)).toBe(committedKeys[i]));

      await h.proposeCommitted(noOp());
      await h.advance(1000);
      await expectConverged(h);
    });
  });

  it('CT-03-21 two candidates in the same term never give 2 GMs in that term, and the cluster settles on 1 GM (50 seeds)', async () => {
    await forEachSeed(async (h, seed) => {
      // Two nodes time out together before anyone else: both run for term 1.
      const [a, b] = [(seed % 5) + 1, ((seed + 2) % 5) + 1];
      void h.node(a).consensus.onElectionTimeout();
      void h.node(b).consensus.onElectionTimeout();
      expect(h.node(a).consensus.currentTerm()).toBe(h.node(b).consensus.currentTerm());

      const gm = await h.waitForLeader(10_000); // Election Safety is checked at every step meanwhile
      await h.advance(400);
      expect(gmCount(h)).toBe(1);
      for (const ids of h.leadersByTermSnapshot().values()) expect(ids).toHaveLength(1);
      expect(live(h).every((n) => n.consensus.roleInfo().leaderId === gm.id)).toBe(true);
    });
  });

  it('CT-04-21 a 2–3 split with the GM on the 2 side: the 2 side never moves its commitOffset, the 3 side goes on, and after heal every log is the same (50 seeds)', async () => {
    await forEachSeed(async (h) => {
      const oldGm = await h.waitForLeader(5000);
      await h.proposeCommitted(noOp());
      await h.advance(400);
      const minority = [oldGm.id, ALL.find((id) => id !== oldGm.id)!];
      const majority = ALL.filter((id) => !minority.includes(id));
      h.partition([minority, majority]);

      const frozen = minority.map((id) => h.node(id).replication.commitOffset());
      void oldGm.actionLog.propose(noOp()).catch(() => undefined); // can never commit on 2 of 5
      await h.advance(6000);
      expect(minority.map((id) => h.node(id).replication.commitOffset())).toEqual(frozen);

      const newGm = h.leader();
      expect(newGm && majority.includes(newGm.id)).toBe(true);
      await h.proposeCommitted(noOp());

      h.heal();
      await h.advance(3000);
      await h.proposeCommitted(noOp());
      await h.advance(1000);
      await expectConverged(h);
    });
  });

  it('CT-05-21 a 3–2 split with the GM on the 3 side: the GM stays, the 2 side never wins, and after heal no stale node wins (50 seeds)', async () => {
    await forEachSeed(async (h) => {
      const gm = await h.waitForLeader(5000);
      await h.proposeCommitted(noOp());
      await h.advance(400);
      const others = ALL.filter((id) => id !== gm.id);
      const minority = others.slice(0, 2);
      const majority = ALL.filter((id) => !minority.includes(id));
      const term = gm.consensus.currentTerm();
      h.partition([majority, minority]);

      for (let i = 0; i < 3; i += 1) await h.proposeCommitted(noOp());
      await h.advance(6000);
      expect(gm.consensus.roleInfo()).toMatchObject({ role: 'GM', term });
      expect(h.leader()?.id).toBe(gm.id);
      const committed = gm.replication.commitOffset();

      h.heal();
      await h.advance(4000);
      // The minority missed committed entries, so its logs are behind: neither of its nodes may ever be GM.
      for (const ids of h.leadersByTermSnapshot().values()) for (const id of minority) expect(ids).not.toContain(id);
      const after = h.leader()!;
      expect(after.replication.commitOffset()).toBeGreaterThanOrEqual(committed);
      await h.proposeCommitted(noOp());
      await h.advance(1000);
      await expectConverged(h);
    });
  });

  it('CT-06-21 with 30% of messages dropped, every proposal is acknowledged and every committed log is the same (50 seeds)', async () => {
    await forEachSeed(async (h, seed) => {
      await h.waitForLeader(5000);
      h.setDrop(30);
      const acked: number[] = [];
      // docs/10 asks for 500 proposals under 30% drop: CT-06-01 (replication.spec) runs 500 on one seed; here 20 per
      // seed × 50 seeds = 1 000 proposals spread over 50 schedules, keeping the suite near 20 s instead of minutes.
      for (let i = 0; i < 20; i += 1) {
        acked.push(await h.proposeCommitted({ type: 'NoOp', requestId: `s${seed}-${i}`, payload: {} }));
      }
      h.setDrop(0);
      await h.advance(2000);
      await expectConverged(h);
      const gm = h.leader()!;
      for (const [i, offset] of acked.entries()) expect(gm.log.get(offset)?.requestId).toBe(`s${seed}-${i}`);
    });
  });
});
