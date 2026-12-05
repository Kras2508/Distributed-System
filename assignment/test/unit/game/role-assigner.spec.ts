import type { RoleCard } from '../../../src/shared/types/entries';
import { RoleAssigner, mulberry32 } from '../../../src/game/role-assigner';

function countRoles(roles: Map<string, RoleCard>): Record<RoleCard, number> {
  const counts: Record<RoleCard, number> = { WOLF: 0, GUARD: 0, SEER: 0, VILLAGER: 0 };
  for (const role of roles.values()) {
    counts[role] += 1;
  }
  return counts;
}

describe('UT-M7-01 RoleAssigner', () => {
  const assigner = new RoleAssigner();

  it('UT-M7-01 produces identical role assignments for the same seed and player set regardless of input order', () => {
    const players = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const shuffledInput = ['p6', 'p2', 'p5', 'p1', 'p4', 'p3'];
    const snapshotInput = [...shuffledInput];

    const run1 = assigner.assign(players, 123456);
    const run2 = assigner.assign(players, 123456);
    const run3 = assigner.assign(shuffledInput, 123456);

    expect([...run1.entries()]).toEqual([...run2.entries()]);
    expect([...run1.entries()]).toEqual([...run3.entries()]);
    // Must not mutate caller array
    expect(shuffledInput).toEqual(snapshotInput);
  });

  it('UT-M7-01 assigns exact role counts for every valid player count from 5 to 10', () => {
    const expected: Array<[number, Record<RoleCard, number>]> = [
      [5, { WOLF: 1, GUARD: 1, SEER: 1, VILLAGER: 2 }],
      [6, { WOLF: 1, GUARD: 1, SEER: 1, VILLAGER: 3 }],
      [7, { WOLF: 1, GUARD: 1, SEER: 1, VILLAGER: 4 }],
      [8, { WOLF: 2, GUARD: 1, SEER: 1, VILLAGER: 4 }],
      [9, { WOLF: 2, GUARD: 1, SEER: 1, VILLAGER: 5 }],
      [10, { WOLF: 2, GUARD: 1, SEER: 1, VILLAGER: 6 }],
    ];

    for (const [count, expectedCounts] of expected) {
      const ids = Array.from({ length: count }, (_, idx) => `p${idx + 1}`);
      const assigned = assigner.assign(ids, 9001 + count);

      expect(assigned.size).toBe(count);
      expect(countRoles(assigned)).toEqual(expectedCounts);
      for (const id of ids) {
        expect(assigned.has(id)).toBe(true);
      }
    }
  });

  it('UT-M7-01 varies assignments across different seeds using deterministic mulberry32', () => {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'];
    const uniqueLayouts = new Set<string>();
    for (let seed = 1; seed <= 20; seed += 1) {
      const assigned = assigner.assign(ids, seed);
      uniqueLayouts.add(JSON.stringify([...assigned.entries()]));
    }

    expect(uniqueLayouts.size).toBeGreaterThan(5);

    // mulberry32 is deterministic and outputs numbers in [0, 1)
    const rngA = mulberry32(42);
    const rngB = mulberry32(42);
    for (let i = 0; i < 10; i += 1) {
      const v = rngA();
      expect(v).toBe(rngB());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('UT-M7-01 rejects invalid player counts, duplicate playerIds, and non-integer seeds', () => {
    expect(() => assigner.assign(['p1', 'p2', 'p3', 'p4'], 1)).toThrow(RangeError);
    expect(() =>
      assigner.assign(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11'], 1),
    ).toThrow(RangeError);
    expect(() => assigner.assign(['p1', 'p2', 'p3', 'p4', 'p2'], 1)).toThrow(RangeError);
    expect(() => assigner.assign(['p1', 'p2', 'p3', 'p4', 'p5'], 1.5)).toThrow(RangeError);
    expect(() => assigner.assign(['p1', 'p2', 'p3', 'p4', 'p5'], Number.NaN)).toThrow(RangeError);
  });
});
