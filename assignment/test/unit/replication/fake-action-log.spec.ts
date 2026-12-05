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

    log.onCommitted((entry) => receivedA.push(entry));
    expect(receivedA).toEqual([{ offset: 1, term: 1, type: 'NoOp', payload: {} }]);

    const r1 = await log.propose({
      type: 'PlayerJoined',
      requestId: 'r-1',
      clientId: 'p1',
      clientSeq: 1,
      payload: { playerId: 'p1', name: 'An', tokenHash: 'hash-1' },
    });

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

  it('UT-M8-04 still marks GM ready when a handler throws during commitNoOp or when re-entering GM in same term', () => {
    const log = new FakeActionLog({
      nodeId: 4,
      initialRole: { role: 'GM', term: 1, ready: false },
    });
    const roleEvents: RoleInfo[] = [];
    log.onRoleChanged((r) => roleEvents.push(r));
    log.onCommitted((e) => {
      if (e.type === 'NoOp') {
        throw new Error('noop handler failure');
      }
    });

    expect(() => log.commitNoOp()).toThrow('noop handler failure');
    // NoOp committed, so GM must NOT be stuck at NOT_READY
    expect(log.roleInfo().ready).toBe(true);
    expect(roleEvents[roleEvents.length - 1]).toEqual({ role: 'GM', term: 1, leaderId: 4, ready: true });

    // Stepping down to BACKUP and re-entering GM in the same term restores ready via existing term NoOp
    log.setRole({ role: 'BACKUP', term: 1, leaderId: 2 });
    expect(log.roleInfo().ready).toBe(false);
    log.setRole({ role: 'GM', term: 1, ready: true });
    expect(log.roleInfo().ready).toBe(true);
    expect(log.entries()).toHaveLength(1);
  });

  it('UT-M8-04 preserves strict offset order and isolates errors per offset during re-entrant propose', async () => {
    const log = new FakeActionLog();
    const orderHandler1: number[] = [];
    const orderHandler2: number[] = [];
    let nestedPromise: Promise<{ offset: number; term: number }> | undefined;

    log.onCommitted((entry) => {
      orderHandler1.push(entry.offset);
      if (entry.type === 'PhaseClosed') {
        nestedPromise = log.propose({
          type: 'NightResolved',
          payload: { round: 1, deaths: [], seerResult: null },
        });
      }
      if (entry.type === 'NightResolved') {
        throw new Error('nested-entry-only error');
      }
    });
    log.onCommitted((entry) => {
      orderHandler2.push(entry.offset);
    });

    // Outer propose(PhaseClosed@2) succeeds; only the nested propose(NightResolved@3) rejects
    const outer = await log.propose({
      type: 'PhaseClosed',
      payload: { phase: 'NIGHT', round: 1, reason: 'all' },
    });
    expect(outer).toEqual({ offset: 2, term: 1 });
    await expect(nestedPromise).rejects.toThrow('nested-entry-only error');
    expect(orderHandler1).toEqual([1, 2, 3]);
    expect(orderHandler2).toEqual([1, 2, 3]);
    expect(log.lastApplied()).toBe(3);
  });

  it('UT-M8-04 surfaces AggregateError for multiple throwing handlers and supports onHandlerError observer', async () => {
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

  it('UT-M8-04 supports autoApply=false + flushApplied() so read-your-writes waitApplied can be tested', async () => {
    const log = new FakeActionLog({ autoApply: false });
    const received: number[] = [];
    log.onCommitted((e) => received.push(e.offset));
    expect(received).toEqual([1]);

    const res = await log.propose({
      type: 'CastVote',
      requestId: 'v-1',
      clientId: 'p1',
      clientSeq: 1,
      payload: { targetId: 'p2' },
    });

    // Offset 2 is committed, but NOT applied yet (models real Raft gap before apply)
    expect(res).toEqual({ offset: 2, term: 1 });
    expect(log.lastApplied()).toBe(1);
    expect(received).toEqual([1]);

    // Flushing applies offset 2 and updates lastApplied
    expect(log.flushApplied()).toBe(2);
    expect(log.lastApplied()).toBe(2);
    expect(received).toEqual([1, 2]);

    // Handler errors in autoApply=false mode surface when flushApplied() runs, not on propose()
    log.onCommitted((e) => {
      if (e.type === 'GameEnded') throw new Error('deferred apply error');
    });
    const ended = await log.propose({ type: 'GameEnded', payload: { winner: 'VILLAGERS' } });
    expect(ended).toEqual({ offset: 3, term: 1 });
    expect(() => log.flushApplied()).toThrow('deferred apply error');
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

    const gm = new FakeActionLog({ nodeId: 1 });
    gm.replicateCommitted({ type: 'NoOp', payload: {} }, 4);
    expect(gm.roleInfo()).toEqual({ role: 'BACKUP', term: 4, leaderId: null, ready: false });
    await expect(gm.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({
      leaderId: null,
      reason: 'NOT_LEADER',
    });
  });
});
