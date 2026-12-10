/** Shared by the two CT-*-21 seed suites (split so jest runs them in parallel): 50 seeds, convergence check. */
import type { NodeId } from '../../src/shared/types/envelope';
import { ClusterHarness, type HarnessNode } from './cluster-harness';

export const SEEDS = Array.from({ length: 50 }, (_, i) => i + 1);
export const ALL: NodeId[] = [1, 2, 3, 4, 5];

/** Runs `scenario` once per seed on a fresh 5-node harness; the error message carries the seed. */
export async function forEachSeed(scenario: (h: ClusterHarness, seed: number) => Promise<void>): Promise<void> {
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

export const noOp = () => ({ type: 'NoOp' as const, payload: {} });
export const live = (h: ClusterHarness): HarnessNode[] => ALL.map((id) => h.node(id)).filter((n) => n.alive);
export const gmCount = (h: ClusterHarness): number => live(h).filter((n) => n.consensus.roleInfo().role === 'GM').length;
export const entryKey = (n: HarnessNode, offset: number): string => {
  const e = n.log.get(offset);
  return e ? `${e.term}/${e.type}/${e.requestId ?? ''}` : 'missing';
};

/**
 * Advances until a GM is up and every live node has applied the GM's whole commitOffset (at most 5 s of simulated
 * time), then checks that every live node holds the same log up to it.
 */
export async function expectConverged(h: ClusterHarness): Promise<void> {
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
