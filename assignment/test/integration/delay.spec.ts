/**
 * NFR-AV-02 in simulated time (the in-process twin of CH-02), on the timing of config/cluster.json: no extra
 * election, and commands keep committing.
 *
 * - CH-02-11: every message delayed 500 ms one way for 5 minutes. The GM only counts a peer as heard (check-quorum)
 *   when its AppendEntries reply comes back before rpcTimeoutMs; the round trip is 1 000 ms, so rpcTimeoutMs must
 *   exceed it (at the old 500 every reply timed out and the GM stepped down each election timeout: 152 term increases
 *   in 5 minutes on 5 real processes).
 * - CH-02-12: a few lost messages. With rpcTimeoutMs (1 500) equal to the shortest election timeout, a GM that waited
 *   for a lost AppendEntries to time out before sending the next one left that peer without heartbeats long enough
 *   to start an election (1 % drop: 80 extra elections in 10 × 120 s). Heartbeat ticks now send regardless.
 */
import { ClusterHarness } from './cluster-harness';

jest.setTimeout(120_000);

const IDS = [1, 2, 3, 4, 5];

/**
 * Runs the fault for rounds × roundMs, one proposal per round; returns GM id and every node's term before and after.
 * The invariants are checked once at the end (checking every 50 ms step makes a 5-minute run ~20× slower).
 */
async function underFault(seed: number, fault: (h: ClusterHarness) => void, rounds: number, roundMs: number) {
  jest.useFakeTimers();
  jest.setSystemTime(10_000);
  const h = new ClusterHarness({ n: 5, seed });
  try {
    await h.start();
    const gm = await h.waitForLeader(5000);
    await h.proposeCommitted({ type: 'NoOp', payload: {} });
    const term = gm.consensus.currentTerm();

    fault(h);
    for (let i = 0; i < rounds; i += 1) {
      await h.proposeCommitted({ type: 'NoOp', requestId: `d${seed}-${i}`, payload: {} });
      await h.advance(roundMs);
    }
    h.assertInvariants();
    return { seed, before: { leader: gm.id, terms: IDS.map(() => term) }, after: { leader: h.leader()?.id, terms: IDS.map((id) => h.node(id).consensus.currentTerm()) } };
  } finally {
    await h.stop();
    jest.useRealTimers();
  }
}

describe('CH-02 in-process: no extra election under delay or a few lost messages (NFR-AV-02)', () => {
  afterEach(() => jest.useRealTimers());

  it('CH-02-11 with 500 ms one-way delay for 5 minutes of simulated time: same GM, same term, every proposal commits (5 seeds)', async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const run = await underFault(seed, (h) => h.setDelay(500), 60, 5000);
      expect({ seed, ...run.after }).toEqual({ seed, ...run.before });
    }
  });

  it('CH-02-12 with 5 % of messages dropped for 2 minutes: a lost AppendEntries does not let a backup start an election (10 seeds)', async () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const run = await underFault(seed, (h) => h.setDrop(5), 24, 5000);
      expect({ seed, ...run.after }).toEqual({ seed, ...run.before });
    }
  });

  it('CH-02-13 the same delay with the old rpcTimeoutMs of 500 (below the 1 000 ms round trip) makes the GM step down: why the config uses 1500', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);
    const h = new ClusterHarness({ n: 5, seed: 1, rpcTimeoutMs: 500 });
    try {
      await h.start();
      const term = (await h.waitForLeader(5000)).consensus.currentTerm();
      h.setDelay(500);
      await h.advance(30_000);
      expect(Math.max(...IDS.map((id) => h.node(id).consensus.currentTerm()))).toBeGreaterThan(term + 3);
      h.assertInvariants();
    } finally {
      await h.stop();
      jest.useRealTimers();
    }
  });
});
