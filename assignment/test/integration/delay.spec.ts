/**
 * NFR-AV-02 in simulated time (the in-process twin of CH-02): with every message delayed by 500 ms one way, the
 * cluster must not hold a single extra election, and commands must keep committing.
 *
 * Why the RPC timeout matters: the GM only counts a peer as heard (check-quorum) when its AppendEntries reply comes
 * back before rpcTimeoutMs. With 500 ms each way the round trip is 1 000 ms, so at the 500 ms of docs/03 every reply
 * times out, the GM hears no majority within an election timeout, steps down, and a new election starts — about one
 * every 2 s (CH-02 on 5 real processes: 143 term increases in 5 minutes). These runs use rpcTimeoutMs = 1500 (> the
 * round trip); the same test at 500 fails.
 */
import { ClusterHarness } from './cluster-harness';

jest.setTimeout(60_000);

const SEEDS = Array.from({ length: 10 }, (_, i) => i + 1);

describe('CH-02 in-process: no extra election under 500 ms one-way delay (NFR-AV-02)', () => {
  afterEach(() => jest.useRealTimers());

  it('CH-02-11 with 500 ms one-way delay for 60 s of simulated time: same GM, same term, and every proposal commits (10 seeds)', async () => {
    for (const seed of SEEDS) {
      jest.useFakeTimers();
      jest.setSystemTime(10_000);
      const h = new ClusterHarness({ n: 5, seed, rpcTimeoutMs: 1500, checkEveryStep: true });
      try {
        await h.start();
        const gm = await h.waitForLeader(5000);
        await h.proposeCommitted({ type: 'NoOp', payload: {} });
        const term = gm.consensus.currentTerm();

        h.setDelay(500);
        for (let i = 0; i < 12; i += 1) {
          await h.proposeCommitted({ type: 'NoOp', requestId: `d${seed}-${i}`, payload: {} });
          await h.advance(4000);
        }
        const terms = [1, 2, 3, 4, 5].map((id) => h.node(id).consensus.currentTerm());
        expect({ seed, leader: h.leader()?.id, terms }).toEqual({ seed, leader: gm.id, terms: [term, term, term, term, term] });
        h.assertInvariants();
      } finally {
        await h.stop();
        jest.useRealTimers();
      }
    }
  });
});
