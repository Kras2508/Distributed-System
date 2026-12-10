import { NotLeaderError, type LogEntry, type ProposedEntry } from '../../src/shared/ports/action-log.port';
import { ClusterHarness, type HarnessNode } from './cluster-harness';

const noOp = (offset: number, term: number): LogEntry<'NoOp'> => ({ offset, term, type: 'NoOp', payload: {} });

/** What a node has applied, as comparable tuples. */
const appliedOf = (node: HarnessNode) => node.committed.map((e) => [e.offset, e.term, e.type]);

/**
 * Proposes on whichever node is the ready GM and advances simulated time until the entry commits. A GM
 * lost mid-way (drops, partition) rejects with NotLeaderError: then retry at the next GM, as a gateway does.
 */
async function proposeCommitted(h: ClusterHarness, entry: ProposedEntry): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const gm = await h.waitForLeader(10_000);
    if (!gm.consensus.roleInfo().ready) {
      await h.advance(100);
      continue;
    }
    let outcome: { offset: number } | Error | undefined;
    gm.actionLog.propose(entry).then(
      (res) => (outcome = res),
      (err: Error) => (outcome = err),
    );
    for (let waited = 0; outcome === undefined && waited < 5000; waited += 50) await h.advance(50);
    if (outcome !== undefined && !(outcome instanceof Error)) return outcome.offset;
    if (outcome !== undefined && !(outcome instanceof NotLeaderError)) throw outcome;
  }
  throw new Error('entry never committed');
}

describe('ClusterHarness Early Integration Tests (QB-09a)', () => {
  let harness: ClusterHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.stop();
      harness = null;
    }
    jest.useRealTimers();
  });

  it('CT-01-11 elects 1 GM within 5000ms simulated time and passes invariants', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    harness = new ClusterHarness({ n: 5, seed: 42 });
    await harness.start();

    const gm = await harness.waitForLeader(5000);
    expect(gm.alive).toBe(true);
    expect(gm.consensus.roleInfo().role).toBe('GM');
    expect(harness.leader()?.id).toBe(gm.id);

    const backups = [1, 2, 3, 4, 5]
      .filter((id) => id !== gm.id)
      .map((id) => harness!.node(id));
    for (const backup of backups) {
      await expect(
        backup.actionLog.propose({ type: 'NoOp', payload: {} }),
      ).rejects.toBeInstanceOf(NotLeaderError);
    }

    // docs/10 CT-01: after one heartbeat every node is in the GM's term and follows it.
    await harness.advance(400);
    for (const id of [1, 2, 3, 4, 5]) {
      expect(harness.node(id).consensus.roleInfo()).toMatchObject({ term: gm.consensus.currentTerm(), leaderId: gm.id });
    }
    harness.assertInvariants();
  });

  it('CT-02-11 kill leader elects new GM on higher term and restart rejoins as BACKUP at new term', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    harness = new ClusterHarness({ n: 5, seed: 42 });
    await harness.start();

    const oldLeader = await harness.waitForLeader(5000);
    const oldLeaderId = oldLeader.id;
    const oldTerm = oldLeader.consensus.currentTerm();

    await harness.kill(oldLeaderId);
    expect(harness.node(oldLeaderId).alive).toBe(false);
    expect(harness.leader()).toBeNull();

    const newLeader = await harness.waitForLeader(5000);
    expect(newLeader.id).not.toBe(oldLeaderId);
    expect(newLeader.consensus.currentTerm()).toBeGreaterThan(oldTerm);

    await harness.restart(oldLeaderId);
    expect(harness.node(oldLeaderId).alive).toBe(true);
    expect(harness.node(oldLeaderId).consensus.roleInfo().role).toBe('BACKUP');

    await harness.advance(600);
    const rejoined = harness.node(oldLeaderId).consensus.roleInfo();
    expect(rejoined.role).toBe('BACKUP');
    expect(rejoined.term).toBe(newLeader.consensus.currentTerm());
    expect(rejoined.leaderId).toBe(newLeader.id);

    harness.assertInvariants();
  });

  it('CT-04-11 partition [[1,2],[3,4,5]] then heal converges safely and passes invariants', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    harness = new ClusterHarness({ n: 5, seed: 42 });
    await harness.start();

    await harness.waitForLeader(5000);
    harness.partition([
      [1, 2],
      [3, 4, 5],
    ]);

    await harness.advance(5000);
    harness.assertInvariants();

    const majorityLeader = harness.leader();
    expect(majorityLeader).not.toBeNull();
    expect([3, 4, 5]).toContain(majorityLeader!.id);
    expect(harness.node(1).consensus.roleInfo().role).not.toBe('GM');
    expect(harness.node(2).consensus.roleInfo().role).not.toBe('GM');

    // docs/10 CT-04: the majority keeps committing, the minority's commitOffset does not move.
    const minorityCommit = [1, 2].map((id) => harness!.node(id).replication.commitOffset());
    const offset = await proposeCommitted(harness, { type: 'NoOp', payload: {} });
    expect(majorityLeader!.replication.commitOffset()).toBeGreaterThanOrEqual(offset);
    expect([1, 2].map((id) => harness!.node(id).replication.commitOffset())).toEqual(minorityCommit);

    harness.heal();
    // Allow at least one heartbeat round-trip (300ms) so any higher term from minority
    // forces the old GM to step down before waiting for the converged leader.
    await harness.advance(600);
    const convergedLeader = await harness.waitForLeader(5000);
    expect(convergedLeader.consensus.roleInfo().role).toBe('GM');

    await harness.advance(600);
    const finalLeader = harness.leader();
    expect(finalLeader).not.toBeNull();
    const leaderTerm = finalLeader!.consensus.currentTerm();
    for (const id of [1, 2, 3, 4, 5]) {
      const info = harness.node(id).consensus.roleInfo();
      expect(info.term).toBe(leaderTerm);
      if (id !== finalLeader!.id) {
        expect(info.role).toBe('BACKUP');
      } else {
        expect(info.role).toBe('GM');
      }
    }
    // After heal every node applied the same entries, including the one committed during the partition.
    const reference = appliedOf(finalLeader!);
    expect(reference.map(([o]) => o)).toContain(offset);
    for (const id of [1, 2, 3, 4, 5]) expect(appliedOf(harness.node(id))).toEqual(reference);

    harness.assertInvariants();
  });

  it('CT-01-12 attaches and stops makeApp instances and checks invariants', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);

    const attached: number[] = [];
    const stopped: number[] = [];

    harness = new ClusterHarness({
      n: 3,
      seed: 7,
      makeApp: (nodeId) => ({
        hooks: {
          lookupProcessed: () => undefined,
          stateHash: () => `hash-${nodeId}`,
        },
        attach: async (core) => {
          attached.push(nodeId);
          expect(core.peers).toHaveLength(2);
          expect(core.status().stateHash).toBe(`hash-${nodeId}`);
        },
        stop: async () => {
          stopped.push(nodeId);
        },
      }),
    });

    await harness.start();
    expect(attached).toEqual([1, 2, 3]);

    const gm = await harness.waitForLeader(5000);
    expect(gm.app).toBeDefined();
    harness.assertInvariants();

    await harness.stop();
    harness = null;
    expect(stopped).toEqual([1, 2, 3]);
  });

  it('CT-H-01 assertInvariants throws when two nodes are GM in the same term (Election Safety)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);
    harness = new ClusterHarness({ n: 3, seed: 7 });
    await harness.start();
    const gm = await harness.waitForLeader(5000);
    await harness.advance(400); // one heartbeat: every node is in the GM's term
    const term = gm.consensus.currentTerm();
    const otherId = [1, 2, 3].find((id) => id !== gm.id)!;
    expect(harness.node(otherId).consensus.currentTerm()).toBe(term);
    harness.assertInvariants();

    // Fault injection (test only): a broken node declares itself GM in the same term.
    const rogue = harness.node(otherId).consensus as unknown as { currentRole: string; emitRoleChanged(): void };
    rogue.currentRole = 'GM';
    rogue.emitRoleChanged();

    expect(() => harness!.assertInvariants()).toThrow(`Election Safety violated in term ${term}`);
  });

  it('CT-H-02 assertInvariants throws when two logs share an entry but differ before it (Log Matching)', async () => {
    jest.useFakeTimers(); // no time passes: no election, logs are only what the test appends
    harness = new ClusterHarness({ n: 3, seed: 7 });
    await harness.start();

    await harness.node(1).log.append([noOp(1, 1), noOp(2, 2)]);
    await harness.node(2).log.append([noOp(1, 1), noOp(2, 3)]);
    harness.assertInvariants(); // diverging uncommitted tails are allowed

    await harness.node(3).log.append([noOp(1, 2), noOp(2, 2)]);
    expect(() => harness!.assertInvariants()).toThrow('Log Matching violated between node 1 and node 3 at offset 1');
  });

  it('CT-H-03 proposals commit on every node in order despite setDrop(30) and setDelay(20), and apply identically after heal', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);
    harness = new ClusterHarness({ n: 5, seed: 11 });
    await harness.start();
    const gm = await harness.waitForLeader(5000);
    await harness.advance(400);
    expect(gm.consensus.roleInfo().ready).toBe(true);

    // setDelay holds every message back: a commit needs AppendEntries out and its reply back (2 × 200 ms).
    harness.setDelay(200);
    let settled = false;
    const delayed = gm.actionLog.propose({ type: 'NoOp', payload: {} }).then(() => (settled = true));
    await harness.advance(300);
    expect(settled).toBe(false);
    await harness.advance(300);
    await delayed;
    expect(settled).toBe(true);

    harness.setDrop(30);
    harness.setDelay(20);
    const offsets: number[] = [];
    for (let i = 0; i < 10; i += 1) offsets.push(await proposeCommitted(harness, { type: 'NoOp', payload: {} }));
    expect([...offsets].sort((a, b) => a - b)).toEqual(offsets); // committed in proposal order

    harness.heal();
    await harness.advance(1000);
    const reference = appliedOf(harness.leader()!);
    for (const o of offsets) expect(reference.map(([off]) => off)).toContain(o);
    for (const id of [1, 2, 3, 4, 5]) expect(appliedOf(harness.node(id))).toEqual(reference);
    harness.assertInvariants();
  });
});
