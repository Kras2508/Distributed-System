import {
  type ActionLogPort,
  type LogEntry,
  NotLeaderError,
  type RoleInfo,
} from '../../../src/shared/ports/action-log.port';
import { FakeActionLog } from '../../../src/replication/fake-action-log';

describe('UT-M8-04 FakeActionLog (LSP contract of ActionLogPort)', () => {
  it('UT-M8-04 assigns gap-free increasing offsets and invokes onCommitted once per offset in order', async () => {
    const log: ActionLogPort = new FakeActionLog({ nodeId: 1 });
    const receivedA: LogEntry[] = [];
    const receivedB: LogEntry[] = [];

    log.onCommitted((entry) => receivedA.push(entry));
    log.onCommitted((entry) => receivedB.push(entry));

    expect(log.lastApplied()).toBe(0);

    const r1 = await log.propose({
      type: 'PlayerJoined',
      requestId: 'r-1',
      clientId: 'p1',
      clientSeq: 1,
      payload: { playerId: 'p1', name: 'An', tokenHash: 'hash-1' },
    });
    const r2 = await log.propose({
      type: 'PlayerJoined',
      requestId: 'r-2',
      clientId: 'p2',
      clientSeq: 1,
      payload: { playerId: 'p2', name: 'Binh', tokenHash: 'hash-2' },
    });

    expect(r1).toEqual({ offset: 1, term: 1 });
    expect(r2).toEqual({ offset: 2, term: 1 });
    expect(log.lastApplied()).toBe(2);
    expect(receivedA.map((e) => e.offset)).toEqual([1, 2]);
    expect(receivedB.map((e) => e.offset)).toEqual([1, 2]);
    expect(receivedA[0].term).toBe(1);
    expect(receivedA[1].payload).toEqual({ playerId: 'p2', name: 'Binh', tokenHash: 'hash-2' });
  });

  it('UT-M8-04 rejects propose with NotLeaderError(NOT_LEADER) in BACKUP and CANDIDATE modes', async () => {
    const backup = new FakeActionLog({
      nodeId: 2,
      initialRole: { role: 'BACKUP', term: 3, leaderId: 5 },
    });

    expect(backup.roleInfo()).toEqual({ role: 'BACKUP', term: 3, leaderId: 5, ready: false });

    await expect(backup.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({
      leaderId: 5,
      reason: 'NOT_LEADER',
    });
    await expect(backup.propose({ type: 'NoOp', payload: {} })).rejects.toBeInstanceOf(NotLeaderError);
    expect(backup.lastApplied()).toBe(0);
    expect(backup.entries()).toEqual([]);

    backup.setRole({ role: 'CANDIDATE', term: 4 });
    expect(backup.roleInfo()).toEqual({ role: 'CANDIDATE', term: 4, leaderId: null, ready: false });
    await expect(backup.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({
      leaderId: null,
      reason: 'NOT_LEADER',
    });
  });

  it('UT-M8-04 rejects propose with NotLeaderError(NOT_READY) when GM has not committed NoOp yet', async () => {
    const log = new FakeActionLog({
      nodeId: 3,
      initialRole: { role: 'GM', term: 2, ready: false },
    });

    expect(log.roleInfo()).toEqual({ role: 'GM', term: 2, leaderId: 3, ready: false });
    await expect(log.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({
      leaderId: 3,
      reason: 'NOT_READY',
    });
    expect(log.lastApplied()).toBe(0);

    // Once NoOp commits and GM becomes ready, propose succeeds in term 2
    log.setRole({ ready: true });
    const res = await log.propose({ type: 'NoOp', payload: {} });
    expect(res).toEqual({ offset: 1, term: 2 });
    expect(log.lastApplied()).toBe(1);
  });

  it('UT-M8-04 preserves strict offset order across all handlers when a handler calls propose re-entrantly', async () => {
    const log = new FakeActionLog();
    const orderHandler1: number[] = [];
    const orderHandler2: number[] = [];

    log.onCommitted((entry) => {
      orderHandler1.push(entry.offset);
      if (entry.type === 'PhaseClosed') {
        void log.propose({
          type: 'NightResolved',
          payload: { round: 1, deaths: [], seerResult: null },
        });
      }
    });
    log.onCommitted((entry) => {
      orderHandler2.push(entry.offset);
    });

    await log.propose({
      type: 'PhaseClosed',
      payload: { phase: 'NIGHT', round: 1, reason: 'all' },
    });

    expect(orderHandler1).toEqual([1, 2]);
    expect(orderHandler2).toEqual([1, 2]);
    expect(log.lastApplied()).toBe(2);
    expect(log.entries().map((e) => e.type)).toEqual(['PhaseClosed', 'NightResolved']);
  });

  it('UT-M8-04 notifies onRoleChanged listeners, enforces monotonic term, and isolates defensive copies', async () => {
    const log = new FakeActionLog({ nodeId: 1 });
    const transitions: RoleInfo[] = [];
    log.onRoleChanged((info) => transitions.push(info));

    log.setRole({ role: 'BACKUP', term: 2, leaderId: 4 });
    log.setRole({ role: 'GM', term: 3, ready: false });
    log.setRole({ ready: true });

    expect(transitions).toEqual([
      { role: 'BACKUP', term: 2, leaderId: 4, ready: false },
      { role: 'GM', term: 3, leaderId: 1, ready: false },
      { role: 'GM', term: 3, leaderId: 1, ready: true },
    ]);

    // Term must never decrease, and non-GM cannot be ready
    expect(() => log.setRole({ term: 2 })).toThrow(RangeError);
    expect(() => log.setRole({ role: 'BACKUP', ready: true })).toThrow(RangeError);
    expect(() => new FakeActionLog({ initialRole: { role: 'BACKUP', ready: true } })).toThrow(RangeError);
    expect(() => new FakeActionLog({ initialRole: { term: -1 } })).toThrow(RangeError);

    // Mutating returned roleInfo or delivered entry does not corrupt internal state
    const info = log.roleInfo();
    info.term = 999;
    expect(log.roleInfo().term).toBe(3);

    let mutatedSeen = false;
    log.onCommitted((entry) => {
      if (entry.type === 'VoteTallied') {
        const voteEntry = entry as LogEntry<'VoteTallied'>;
        voteEntry.payload.counts.p1 = 999;
        mutatedSeen = true;
      }
    });
    await log.propose({ type: 'VoteTallied', payload: { round: 1, hanged: null, counts: { p1: 1 } } });
    expect(mutatedSeen).toBe(true);
    expect(log.entries()[0].payload).toEqual({ round: 1, hanged: null, counts: { p1: 1 } });
  });

  it('UT-M8-04 supports replicateCommitted on a BACKUP node to test read-your-writes and event publishing', () => {
    const backup = new FakeActionLog({
      nodeId: 2,
      initialRole: { role: 'BACKUP', term: 2, leaderId: 5 },
    });
    const delivered: LogEntry[] = [];
    backup.onCommitted((entry) => delivered.push(entry));

    const entry = backup.replicateCommitted({ type: 'GameEnded', payload: { winner: 'VILLAGERS' } });

    expect(entry).toEqual({ offset: 1, term: 2, type: 'GameEnded', payload: { winner: 'VILLAGERS' } });
    expect(backup.lastApplied()).toBe(1);
    expect(delivered).toEqual([entry]);
  });
});
