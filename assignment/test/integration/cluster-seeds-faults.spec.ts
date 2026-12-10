/**
 * QB-09b: CT-04…06 (partitions, drop) of docs/10 on the ClusterHarness (5 nodes, simulated time), each over 50 seeds, with the 4
 * invariants checked after every simulated step (`checkEveryStep`). A failure names its seed, so
 * `new ClusterHarness({ seed })` replays it exactly. CT-01…03 are in cluster-seeds.spec.ts.
 */
import { ALL, expectConverged, forEachSeed, noOp } from './seed-helpers';

jest.setTimeout(60_000);

describe('QB-09b CT-04…06 over 50 seeds on the ClusterHarness (invariants after every step)', () => {
  afterEach(() => jest.useRealTimers());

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
