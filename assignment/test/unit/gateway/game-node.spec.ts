import { createHash } from 'node:crypto';
import { createInitialGameState } from '../../../src/game/game-state';
import { hashState } from '../../../src/game/hash';
import { decodeState, encodeState } from '../../../src/game/snapshot-codec';
import { GameNode } from '../../../src/gateway/game-node';
import { FakeActionLog } from '../../../src/replication/fake-action-log';
import type { ProposedEntry } from '../../../src/shared/ports/action-log.port';
import type { SnapshotData, SnapshotPort } from '../../../src/shared/ports/hooks.port';

const DEADLINES = { NIGHT: 30000, DAY: 60000 };
const timers = { setTimeout: () => 0, clearTimeout: () => undefined };
const join = (p: string, n: number): ProposedEntry => ({
  type: 'PlayerJoined', clientId: p, clientSeq: n, requestId: `${p}-${n}`, payload: { playerId: p, name: p, tokenHash: 'h' },
});

class MemorySnapshots implements SnapshotPort {
  saved: SnapshotData[] = [];
  constructor(private stored: SnapshotData | null = null) {}
  async save(s: SnapshotData): Promise<void> {
    this.saved.push(s);
    this.stored = s;
  }
  async load(): Promise<SnapshotData | null> {
    return this.stored;
  }
}

const flush = () => new Promise((r) => setImmediate(r));

describe('UT-M4-04 snapshot codec and GameNode snapshot hook', () => {
  it('UT-M4-04 encode → decode restores Maps and Sets with the same hash; the string hashes to stateHash', () => {
    const s = createInitialGameState();
    s.players.set('p1', { playerId: 'p1', name: 'A', tokenHash: 'h', role: 'SEER', alive: true, joinedOffset: 2 });
    s.resolvedNightRounds.add(1);
    s.processed.set('p1-1', { ok: false, offset: 2, reason: 'STALE' });
    const { state, stateHash } = encodeState(s);
    expect(createHash('sha256').update(state).digest('hex')).toBe(stateHash);
    const back = decodeState(state);
    expect(back.players).toBeInstanceOf(Map);
    expect(back.resolvedNightRounds).toBeInstanceOf(Set);
    expect(hashState(back)).toBe(stateHash);
    expect(back.players.get('p1')!.role).toBe('SEER');
  });

  it('UT-M4-04 every node saves a snapshot (string state) after applying PhaseStarted, with its offset and term', async () => {
    const log = new FakeActionLog({ nodeId: 2, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } });
    const snaps = new MemorySnapshots();
    const node = new GameNode();
    await node.attach({ actionLog: log, snapshots: snaps, deadlines: DEADLINES, timers });
    ['p1', 'p2', 'p3', 'p4', 'p5'].forEach((p) => log.replicateCommitted(join(p, 1), 1, 1));
    log.replicateCommitted({ type: 'GameStarted', clientId: 'p1', clientSeq: 2, requestId: 'p1-2', payload: { seed: 3, requestedBy: 'p1' } }, 1, 1);
    expect(snaps.saved).toHaveLength(0);
    const started = log.replicateCommitted({ type: 'PhaseStarted', payload: { phase: 'NIGHT', round: 1, deadlineMs: 1 } }, 1, 1);
    await flush();
    expect(snaps.saved).toHaveLength(1);
    expect(snaps.saved[0]).toEqual(expect.objectContaining({ lastIncludedOffset: started.offset, lastIncludedTerm: 1 }));
    expect(typeof snaps.saved[0].state).toBe('string');
    expect(snaps.saved[0].stateHash).toBe(node.stateHash());
  });

  it('UT-M4-04 a restarted node restores the snapshot and does not apply entries it already contains twice', async () => {
    const first = new FakeActionLog({ nodeId: 1 });
    const snaps = new MemorySnapshots();
    const a = new GameNode();
    await a.attach({ actionLog: first, snapshots: snaps, deadlines: DEADLINES, timers });
    for (const p of ['p1', 'p2', 'p3', 'p4', 'p5']) await first.propose(join(p, 1));
    await first.propose({ type: 'GameStarted', clientId: 'p1', clientSeq: 2, requestId: 'p1-2', payload: { seed: 3, requestedBy: 'p1' } });
    await flush();
    expect(snaps.saved).toHaveLength(1);
    const late = await first.propose(join('p6', 1));
    expect(late.offset).toBeGreaterThan(snaps.saved[0].lastIncludedOffset);

    // Restart: same committed log (same offsets) replayed from offset 1, plus the snapshot on disk.
    const replayLog = new FakeActionLog({ nodeId: 9, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } });
    const b = new GameNode();
    const applySpy = jest.spyOn(b.publisher, 'publish');
    await b.attach({ actionLog: replayLog, snapshots: new MemorySnapshots(snaps.saved[0]), deadlines: DEADLINES, timers });
    for (const e of first.entries()) replayLog.replicateCommitted(e, 1, 1);
    expect(replayLog.lastApplied()).toBe(late.offset);
    expect(b.applied.lastApplied).toBe(late.offset);
    expect(b.stateHash()).toBe(a.stateHash());
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(b.lookupProcessed('p6-1')).toEqual({ offset: late.offset, ok: false, reason: 'GAME_STARTED' });
    expect(b.lookupProcessed('p1-2')).toEqual({ offset: expect.any(Number), ok: true });
  });

  it('UT-M4-04 a snapshot with a wrong hash or a non-string state stops attach instead of starting empty', async () => {
    const good = encodeState(createInitialGameState('g'));
    const base = { lastIncludedOffset: 4, lastIncludedTerm: 1 };
    const attach = (snap: SnapshotData) =>
      new GameNode().attach({ actionLog: new FakeActionLog({ nodeId: 1 }), snapshots: new MemorySnapshots(snap), deadlines: DEADLINES, timers });
    await expect(attach({ ...base, state: good.state, stateHash: 'f'.repeat(64) })).rejects.toThrow('snapshot hash mismatch at offset 4');
    await expect(attach({ ...base, state: { phase: 'LOBBY' }, stateHash: good.stateHash })).rejects.toThrow('not canonical JSON');
    const ok = new GameNode();
    await ok.attach({ actionLog: new FakeActionLog({ nodeId: 1 }), snapshots: new MemorySnapshots({ ...base, ...good }), deadlines: DEADLINES, timers });
    expect(ok.applied.lastApplied).toBe(4);
  });
});
