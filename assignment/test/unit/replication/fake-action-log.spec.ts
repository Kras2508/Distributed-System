import {
  type ActionLogPort,
  type LogEntry,
  NotLeaderError,
  type RoleInfo,
} from '../../../src/shared/ports/action-log.port';
import { FakeActionLog } from '../../../src/replication/fake-action-log';

describe('UT-M8-04 FakeActionLog (LSP contract of ActionLogPort)', () => {
  it('UT-M8-04 delivers every offset from 1 continuously (including initial NoOp replay) once per handler', async () => {
    const fake = new FakeActionLog({ nodeId: 1 });
    const log: ActionLogPort = fake;
    const receivedA: LogEntry[] = [];
    const receivedB: LogEntry[] = [];

    // Registering onCommitted after construction replays offset 1 (NoOp) immediately
    log.onCommitted((entry) => receivedA.push(entry));
    expect(receivedA).toEqual([{ offset: 1, term: 1, type: 'NoOp', payload: {} }]);

    const r1 = await log.propose({
      type: 'PlayerJoined',
      requestId: 'r-1',
      clientId: 'p1',
      clientSeq: 1,
      payload: { playerId: 'p1', name: 'An', tokenHash: 'hash-1' },
    });

    // A handler registered mid-log still receives offsets 1..2 replayed in order, then offset 3 live
    log.onCommitted((entry) => receivedB.push(entry));
    expect(receivedB.map((e) => e.offset)).toEqual([1, 2]);

    const r2 = await log.propose({
      type: 'PlayerJoined',
      requestId: 'r-2',
      clientId: 'p2',
      clientSeq: 1,
      payload: { playerId: 'p2', name: 'Binh', tokenHash: 'hash-2' },
    });

    expect(r1).toEqual({ offset: 2, term: 1 });
    expect(r2).toEqual({ offset: 3, term: 1 });
    expect(log.lastApplied()).toBe(3);
    expect(receivedA.map((e) => e.offset)).toEqual([1, 2, 3]);
    expect(receivedB.map((e) => e.offset)).toEqual([1, 2, 3]);
    expect(receivedA[0].type).toBe('NoOp');
    expect(receivedA[2].payload).toEqual({ playerId: 'p2', name: 'Binh', tokenHash: 'hash-2' });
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
    expect(() => backup.commitNoOp()).toThrow(NotLeaderError);
    expect(backup.lastApplied()).toBe(0);
    expect(backup.entries()).toEqual([]);

    backup.setRole({ role: 'CANDIDATE', term: 4 });
    expect(backup.roleInfo()).toEqual({ role: 'CANDIDATE', term: 4, leaderId: null, ready: false });
    await expect(backup.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({
      leaderId: null,
      reason: 'NOT_LEADER',
    });
  });

  it('UT-M8-04 ties ready=true strictly to NoOp commit and resets ready=false when GM enters a new term', async () => {
    const log = new FakeActionLog({
      nodeId: 3,
      initialRole: { role: 'GM', term: 1, ready: false },
    });
    const timeline: string[] = [];

    log.onCommitted((entry) => timeline.push(`commit:${entry.type}@${entry.offset}:t${entry.term}`));
    log.onRoleChanged((info) => timeline.push(`role:${info.role}:t${info.term}:ready=${info.ready}`));

    expect(log.roleInfo()).toEqual({ role: 'GM', term: 1, leaderId: 3, ready: false });
    await expect(log.propose({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } }))
      .rejects.toMatchObject({ leaderId: 3, reason: 'NOT_READY' });

    const noOp1 = log.commitNoOp();
    expect(noOp1).toEqual({ offset: 1, term: 1, type: 'NoOp', payload: {} });
    expect(log.roleInfo().ready).toBe(true);
    expect(log.commitNoOp()).toEqual(noOp1);
    expect(log.entries()).toHaveLength(1);

    await log.propose({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } });

    log.setRole({ role: 'GM', term: 2 });
    expect(log.roleInfo()).toEqual({ role: 'GM', term: 2, leaderId: 3, ready: false });
    await expect(
      log.propose({ type: 'NightResolved', payload: { round: 1, deaths: [], seerResult: null } }),
    ).rejects.toMatchObject({ leaderId: 3, reason: 'NOT_READY' });

    log.setRole({ ready: true });
    expect(log.roleInfo()).toEqual({ role: 'GM', term: 2, leaderId: 3, ready: true });

    const resolved = await log.propose({
      type: 'NightResolved',
      payload: { round: 1, deaths: [], seerResult: null },
    });
    expect(resolved).toEqual({ offset: 4, term: 2 });

    expect(timeline).toEqual([
      'commit:NoOp@1:t1',
      'role:GM:t1:ready=true',
      'commit:PhaseClosed@2:t1',
      'role:GM:t2:ready=false',
      'commit:NoOp@3:t2',
      'role:GM:t2:ready=true',
      'commit:NightResolved@4:t2',
    ]);
  });

  it('UT-M8-04 transitions through ready=false -> NoOp commit -> ready=true when setRole enters new GM term with ready=true', () => {
    const log = new FakeActionLog({ nodeId: 4, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } });
    const events: string[] = [];

    log.onCommitted((e) => events.push(`commit:${e.type}@${e.offset}:t${e.term}`));
    log.onRoleChanged((r) => events.push(`role:${r.role}:t${r.term}:ready=${r.ready}`));

    log.setRole({ role: 'GM', term: 2, ready: true });

    expect(events).toEqual([
      'role:GM:t2:ready=false',
      'commit:NoOp@1:t2',
      'role:GM:t2:ready=true',
    ]);
    expect(log.entries()).toEqual([{ offset: 1, term: 2, type: 'NoOp', payload: {} }]);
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

    expect(orderHandler1).toEqual([1, 2, 3]);
    expect(orderHandler2).toEqual([1, 2, 3]);
    expect(log.lastApplied()).toBe(3);
    expect(log.entries().map((e) => e.type)).toEqual(['NoOp', 'PhaseClosed', 'NightResolved']);
  });

  it('UT-M8-04 propagates handler exceptions by default after draining, and routes to onHandlerError when provided', async () => {
    // Default mode: never swallows errors silently, while still delivering to other handlers and draining
    const strictLog = new FakeActionLog();
    const strictSecond: number[] = [];
    strictLog.onCommitted((entry) => {
      if (entry.type === 'PhaseClosed') {
        void strictLog.propose({ type: 'NightResolved', payload: { round: 1, deaths: [], seerResult: null } });
        throw new Error('apply bug');
      }
    });
    strictLog.onCommitted((entry) => {
      strictSecond.push(entry.offset);
    });

    await expect(
      strictLog.propose({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } }),
    ).rejects.toThrow('apply bug');
    expect(strictSecond).toEqual([1, 2, 3]);
    expect(strictLog.lastApplied()).toBe(3);

    // Multiple throwing handlers surface AggregateError
    const multiLog = new FakeActionLog();
    multiLog.onCommitted((entry) => {
      if (entry.type === 'GameEnded') throw new Error('err-1');
    });
    multiLog.onCommitted((entry) => {
      if (entry.type === 'GameEnded') throw new Error('err-2');
    });
    await expect(multiLog.propose({ type: 'GameEnded', payload: { winner: 'WOLVES' } })).rejects.toBeInstanceOf(
      AggregateError,
    );

    // Explicit onHandlerError mode: observes errors and lets propose resolve
    const observed: Array<{ message: string; offset: number }> = [];
    const observedLog = new FakeActionLog({
      onHandlerError: (err, entry) => observed.push({ message: (err as Error).message, offset: entry.offset }),
    });
    observedLog.onCommitted((entry) => {
      if (entry.type === 'PhaseClosed') {
        throw new Error('observed failure');
      }
    });
    const res = await observedLog.propose({
      type: 'PhaseClosed',
      payload: { phase: 'NIGHT', round: 1, reason: 'timeout' },
    });
    expect(res).toEqual({ offset: 2, term: 1 });
    expect(observed).toEqual([{ message: 'observed failure', offset: 2 }]);
  });

  it('UT-M8-04 enforces monotonic term, rejects invalid role transitions, and isolates defensive copies', async () => {
    const log = new FakeActionLog({ nodeId: 1 });
    const transitions: RoleInfo[] = [];
    log.onRoleChanged((info) => transitions.push(info));

    log.setRole({ role: 'BACKUP', term: 2, leaderId: 4 });
    log.setRole({ role: 'GM', term: 3, ready: false });
    log.setRole({ ready: true });
    log.setRole({ leaderId: 1 });

    expect(transitions).toEqual([
      { role: 'BACKUP', term: 2, leaderId: 4, ready: false },
      { role: 'GM', term: 3, leaderId: 1, ready: false },
      { role: 'GM', term: 3, leaderId: 1, ready: true },
      { role: 'GM', term: 3, leaderId: 1, ready: true },
    ]);

    expect(() => log.setRole({ term: 2 })).toThrow(RangeError);
    expect(() => log.setRole({ ready: false })).toThrow(RangeError);
    expect(() => log.setRole({ role: 'BACKUP', ready: true })).toThrow(RangeError);
    expect(() => new FakeActionLog({ initialRole: { role: 'BACKUP', ready: true } })).toThrow(RangeError);
    expect(() => new FakeActionLog({ initialRole: { term: -1 } })).toThrow(RangeError);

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
    expect(log.entries()[log.entries().length - 1].payload).toEqual({
      round: 1,
      hanged: null,
      counts: { p1: 1 },
    });
  });

  it('UT-M8-04 enforces non-decreasing term and higher-term step-down in replicateCommitted', async () => {
    // On BACKUP: higher term updates role.term and notifies; lower term throws
    const backup = new FakeActionLog({
      nodeId: 2,
      initialRole: { role: 'BACKUP', term: 2, leaderId: 5 },
    });
    const delivered: LogEntry[] = [];
    const roleEvents: RoleInfo[] = [];
    backup.onCommitted((entry) => delivered.push(entry));
    backup.onRoleChanged((info) => roleEvents.push(info));

    const e1 = backup.replicateCommitted({ type: 'NoOp', payload: {} }, 2);
    const e2 = backup.replicateCommitted({ type: 'GameEnded', payload: { winner: 'VILLAGERS' } }, 3);

    expect(e1).toEqual({ offset: 1, term: 2, type: 'NoOp', payload: {} });
    expect(e2).toEqual({ offset: 2, term: 3, type: 'GameEnded', payload: { winner: 'VILLAGERS' } });
    expect(backup.roleInfo()).toEqual({ role: 'BACKUP', term: 3, leaderId: 5, ready: false });
    expect(roleEvents).toEqual([{ role: 'BACKUP', term: 3, leaderId: 5, ready: false }]);
    expect(delivered).toEqual([e1, e2]);
    expect(() => backup.replicateCommitted({ type: 'NoOp', payload: {} }, 2)).toThrow(RangeError);

    // On GM: receiving a higher-term replicated entry steps down to BACKUP so propose cannot write a lower term
    const gm = new FakeActionLog({ nodeId: 1 });
    gm.replicateCommitted({ type: 'NoOp', payload: {} }, 4);
    expect(gm.roleInfo()).toEqual({ role: 'BACKUP', term: 4, leaderId: null, ready: false });
    await expect(gm.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({
      leaderId: null,
      reason: 'NOT_LEADER',
    });
  });
});
