/**
 * QB-09b: CT-01…03 of docs/10 on the ClusterHarness (5 nodes, simulated time), each over 50 seeds, with the 4
 * invariants checked after every simulated step (`checkEveryStep`). A failure names its seed, so
 * `new ClusterHarness({ seed })` replays it exactly. CT-04…06 are in cluster-seeds-faults.spec.ts, so jest runs
 * the two files in parallel.
 */
import { entryKey, expectConverged, forEachSeed, gmCount, live, noOp } from './seed-helpers';

jest.setTimeout(60_000);

describe('QB-09b CT-01…03 over 50 seeds on the ClusterHarness (invariants after every step)', () => {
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
});
