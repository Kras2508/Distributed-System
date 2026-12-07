import {
  type ActionLogPort,
  type LogEntry,
  NotLeaderError,
  type RoleInfo,
} from '../../../src/shared/ports/action-log.port';
import { FakeActionLog, FakeLogCrashedError } from '../../../src/replication/fake-action-log';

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

  it('UT-M8-04 resolves propose() and marks ready=true even when a handler throws, recording errors without losing offsets', async () => {
    const observed: Array<{ message: string; offset: number }> = [];
    const log = new FakeActionLog({
      nodeId: 4,
      initialRole: { role: 'GM', term: 1, ready: false },
      onHandlerError: (err, entry) => observed.push({ message: (err as Error).message, offset: entry.offset }),
    });
    const deliveredToSecond: number[] = [];
    let nestedPromise: Promise<{ offset: number; term: number }> | undefined;

    log.onCommitted((entry) => {
      if (entry.type === 'NoOp') throw new Error('noop-handler-error');
      if (entry.type === 'PhaseClosed') {
        nestedPromise = log.propose({
          type: 'NightResolved',
          payload: { round: 1, deaths: [], seerResult: null },
        });
        throw new Error('phase-closed-handler-error');
      }
    });
    log.onCommitted((entry) => {
      deliveredToSecond.push(entry.offset);
    });

    // commitNoOp still marks ready=true even when a handler throws
    expect(log.commitNoOp()).toEqual({ offset: 1, term: 1, type: 'NoOp', payload: {} });
    expect(log.roleInfo().ready).toBe(true);

    // In onHandlerError mode, propose() always resolves once committed even when a handler throws
    const outer = await log.propose({
      type: 'PhaseClosed',
      payload: { phase: 'NIGHT', round: 1, reason: 'all' },
    });
    const nested = await nestedPromise!;

    expect(outer).toEqual({ offset: 2, term: 1 });
    expect(nested).toEqual({ offset: 3, term: 1 });
    expect(deliveredToSecond).toEqual([1, 2, 3]);
    expect(log.lastApplied()).toBe(3);
    expect(observed).toEqual([
      { message: 'noop-handler-error', offset: 1 },
      { message: 'phase-closed-handler-error', offset: 2 },
    ]);
    expect(log.handlerErrors.map((e) => e.offset)).toEqual([1, 2]);
  });

  it('UT-M8-04 crashes by default when an onCommitted handler throws, so apply bugs cannot pass silently', async () => {
    const log = new FakeActionLog();
    const second: number[] = [];
    log.onCommitted((e) => {
      if (e.type === 'PhaseClosed') throw new Error('apply bug');
    });
    log.onCommitted((e) => second.push(e.offset));

    // The entry is committed, so propose resolves; the node then behaves as crashed (A1 crash model)
    const res = await log.propose({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } });
    expect(res).toEqual({ offset: 2, term: 1 });
    expect(log.crashError).toBeInstanceOf(FakeLogCrashedError);
    expect(log.crashError?.offset).toBe(2);
    expect((log.crashError?.handlerError as Error).message).toBe('apply bug');
    expect(log.handlerErrors.map((e) => e.offset)).toEqual([2]);
    expect(second).toEqual([1]);

    // Every later operation fails loudly
    await expect(log.propose({ type: 'NoOp', payload: {} })).rejects.toBeInstanceOf(FakeLogCrashedError);
    expect(() => log.lastApplied()).toThrow(FakeLogCrashedError);
    expect(() => log.onCommitted(() => undefined)).toThrow(FakeLogCrashedError);
    expect(() => log.flushApplied()).toThrow(FakeLogCrashedError);
    expect(() => log.setRole({ term: 2 })).toThrow(FakeLogCrashedError);
    expect(() => log.commitNoOp()).toThrow(FakeLogCrashedError);
    expect(() => log.replicateCommitted({ type: 'NoOp', payload: {} }, 5)).toThrow(FakeLogCrashedError);
    expect(log.entries()).toHaveLength(2);

    // A handler that throws while being replayed on registration also crashes the fake
    const replayLog = new FakeActionLog();
    expect(() =>
      replayLog.onCommitted(() => {
        throw new Error('replay bug');
      }),
    ).toThrow(FakeLogCrashedError);
    expect(replayLog.crashError?.offset).toBe(1);
  });

  it('UT-M8-04 preserves strict offset order across all handlers under re-entrant propose', async () => {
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
    expect(log.handlerErrors).toEqual([]);
  });

  it('UT-M8-04 delivers current offset when a handler registers another onCommitted listener mid-apply', async () => {
    const log = new FakeActionLog();
    const lateReceived: number[] = [];

    log.onCommitted((entry) => {
      if (entry.offset === 2) {
        log.onCommitted((lateEntry) => lateReceived.push(lateEntry.offset));
      }
    });

    await log.propose({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } });
    await log.propose({ type: 'NightResolved', payload: { round: 1, deaths: [], seerResult: null } });

    expect(lateReceived).toEqual([1, 2, 3]);
  });

  it('UT-M8-04 respects autoApply=false across constructor, propose, and commitNoOp until flushApplied() runs', async () => {
    const log = new FakeActionLog({ autoApply: false });
    const received: number[] = [];
    log.onCommitted((e) => received.push(e.offset));

    // Constructor committed NoOp@1 without applying it yet
    expect(log.roleInfo().ready).toBe(true);
    expect(log.lastApplied()).toBe(0);
    expect(received).toEqual([]);

    const res = await log.propose({
      type: 'CastVote',
      requestId: 'v-1',
      clientId: 'p1',
      clientSeq: 1,
      payload: { targetId: 'p2' },
    });
    expect(res).toEqual({ offset: 2, term: 1 });
    expect(log.lastApplied()).toBe(0);

    // Entering term 2 and committing NoOp@3 must NOT secretly apply pending entries 1..2
    log.setRole({ role: 'GM', term: 2, ready: true });
    expect(log.roleInfo()).toEqual({ role: 'GM', term: 2, leaderId: 1, ready: true });
    expect(log.lastApplied()).toBe(0);
    expect(received).toEqual([]);

    // Explicit flushApplied() delivers offsets 1, 2, 3 in strict order
    expect(log.flushApplied()).toBe(3);
    expect(log.lastApplied()).toBe(3);
    expect(received).toEqual([1, 2, 3]);
  });

  it('UT-M8-04 enforces Raft election safety (no two GMs per term, no re-entering GM in stepped-down term) and defensive copies', async () => {
    const log = new FakeActionLog({ nodeId: 1 });
    const transitions: RoleInfo[] = [];
    log.onRoleChanged((info) => transitions.push(info));

    // Stepping down in term 1 forbids becoming GM again in term 1 or assigning another leader in term 1
    log.setRole({ role: 'BACKUP', term: 1, leaderId: null });
    expect(() => log.setRole({ role: 'GM', term: 1 })).toThrow(RangeError);
    expect(() => log.setRole({ role: 'BACKUP', term: 1, leaderId: 2 })).toThrow(RangeError);

    // Advancing to term 2 with leader 4 forbids self becoming GM in term 2
    log.setRole({ role: 'BACKUP', term: 2, leaderId: 4 });
    expect(() => log.setRole({ role: 'GM', term: 2 })).toThrow(RangeError);

    // Becoming GM requires a new term (term 3)
    log.setRole({ role: 'GM', term: 3, ready: false });
    log.setRole({ ready: true });
    log.setRole({ leaderId: 1 });

    expect(transitions).toEqual([
      { role: 'BACKUP', term: 1, leaderId: null, ready: false },
      { role: 'BACKUP', term: 2, leaderId: 4, ready: false },
      { role: 'GM', term: 3, leaderId: 1, ready: false },
      { role: 'GM', term: 3, leaderId: 1, ready: true },
      { role: 'GM', term: 3, leaderId: 1, ready: true },
    ]);

    expect(() => log.setRole({ term: 2 })).toThrow(RangeError);
    expect(() => log.setRole({ ready: false })).toThrow(RangeError);
    expect(() => log.setRole({ role: 'GM', leaderId: 2 })).toThrow(RangeError);
    expect(() => log.setRole({ role: 'BACKUP', leaderId: 1 })).toThrow(RangeError);
    expect(() => log.setRole({ role: 'BACKUP', ready: true })).toThrow(RangeError);
    expect(() => new FakeActionLog({ initialRole: { role: 'BACKUP', ready: true } })).toThrow(RangeError);
    expect(() => new FakeActionLog({ initialRole: { term: -1 } })).toThrow(RangeError);

    // Defensive copies on roleInfo and delivered entries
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

  it('UT-M8-04 enforces non-decreasing term and rejects same-term replication onto a GM', async () => {
    const backup = new FakeActionLog({
      nodeId: 2,
      initialRole: { role: 'BACKUP', term: 2, leaderId: 5 },
    });
    const delivered: LogEntry[] = [];
    const roleEvents: RoleInfo[] = [];
    backup.onCommitted((entry) => delivered.push(entry));
    backup.onRoleChanged((info) => roleEvents.push(info));

    const e1 = backup.replicateCommitted({ type: 'NoOp', payload: {} }, 2);
    // An entry of term 3 sent by node 7 means node 7 is the leader of term 3 (Raft: sender = leader of its term)
    const e2 = backup.replicateCommitted({ type: 'GameEnded', payload: { winner: 'VILLAGERS' } }, 3, 7);

    expect(e1).toEqual({ offset: 1, term: 2, type: 'NoOp', payload: {} });
    expect(e2).toEqual({ offset: 2, term: 3, type: 'GameEnded', payload: { winner: 'VILLAGERS' } });
    expect(backup.roleInfo()).toEqual({ role: 'BACKUP', term: 3, leaderId: 7, ready: false });
    expect(roleEvents).toEqual([{ role: 'BACKUP', term: 3, leaderId: 7, ready: false }]);
    expect(delivered).toEqual([e1, e2]);

    // Term 3 already has leader 7: this node cannot also lead term 3, nor accept another leader for it
    expect(() => backup.setRole({ role: 'GM', term: 3 })).toThrow(RangeError);
    expect(() => backup.replicateCommitted({ type: 'NoOp', payload: {} }, 3, 8)).toThrow(RangeError);
    expect(() => backup.replicateCommitted({ type: 'NoOp', payload: {} }, 3, 2)).toThrow(RangeError);
    expect(() => backup.replicateCommitted({ type: 'NoOp', payload: {} }, 2)).toThrow(RangeError);
    expect(backup.roleInfo()).toEqual({ role: 'BACKUP', term: 3, leaderId: 7, ready: false });
    expect(backup.entries()).toHaveLength(2);

    // Higher term without a known sender: leader unknown (null), never the stale leader of term 3
    backup.replicateCommitted({ type: 'NoOp', payload: {} }, 4);
    expect(backup.roleInfo()).toEqual({ role: 'BACKUP', term: 4, leaderId: null, ready: false });
    // Term 4 already has entries from another leader, so this node must move to term 5 to lead
    expect(() => backup.setRole({ role: 'GM', term: 4 })).toThrow(RangeError);
    backup.setRole({ role: 'GM', term: 5, ready: true });
    expect(backup.roleInfo()).toEqual({ role: 'GM', term: 5, leaderId: 2, ready: true });
    expect(backup.entries()[backup.entries().length - 1]).toEqual({ offset: 4, term: 5, type: 'NoOp', payload: {} });

    // Stale term (< currentTerm but >= last entry term) is rejected with NO state change (FR-M3-05)
    const stale = new FakeActionLog({ nodeId: 2, initialRole: { role: 'BACKUP', term: 2, leaderId: 5 } });
    stale.replicateCommitted({ type: 'NoOp', payload: {} }, 2);
    stale.setRole({ term: 5, leaderId: null });
    expect(() => stale.replicateCommitted({ type: 'NoOp', payload: {} }, 3, 9)).toThrow(RangeError);
    expect(stale.roleInfo()).toEqual({ role: 'BACKUP', term: 5, leaderId: null, ready: false });
    expect(stale.entries()).toHaveLength(1);
    stale.replicateCommitted({ type: 'NoOp', payload: {} }, 5, 6);
    expect(stale.roleInfo()).toEqual({ role: 'BACKUP', term: 5, leaderId: 6, ready: false });

    const staleCand = new FakeActionLog({ nodeId: 3, initialRole: { role: 'CANDIDATE', term: 6 } });
    expect(() => staleCand.replicateCommitted({ type: 'NoOp', payload: {} }, 4, 1)).toThrow(RangeError);
    expect(staleCand.roleInfo()).toEqual({ role: 'CANDIDATE', term: 6, leaderId: null, ready: false });
    expect(staleCand.entries()).toEqual([]);

    // A same-term replicated entry steps a CANDIDATE down to BACKUP even when leaderId is omitted
    const candUnknownLeader = new FakeActionLog({ nodeId: 3, initialRole: { role: 'CANDIDATE', term: 6 } });
    candUnknownLeader.replicateCommitted({ type: 'NoOp', payload: {} }, 6);
    expect(candUnknownLeader.roleInfo()).toEqual({ role: 'BACKUP', term: 6, leaderId: null, ready: false });

    // A same-term replicated entry from a newly learned leader updates leaderId (CANDIDATE -> BACKUP)
    const candidate = new FakeActionLog({ nodeId: 3, initialRole: { role: 'CANDIDATE', term: 6 } });
    candidate.replicateCommitted({ type: 'NoOp', payload: {} }, 6, 4);
    expect(candidate.roleInfo()).toEqual({ role: 'BACKUP', term: 6, leaderId: 4, ready: false });

    // On GM: replicating from same/lower term is impossible (sole leader per term)
    const gm = new FakeActionLog({ nodeId: 1 });
    expect(() => gm.replicateCommitted({ type: 'NoOp', payload: {} })).toThrow(RangeError);
    expect(() => gm.replicateCommitted({ type: 'NoOp', payload: {} }, 1)).toThrow(RangeError);

    // Higher term steps GM down to BACKUP following the new leader and forbids propose()
    gm.replicateCommitted({ type: 'NoOp', payload: {} }, 4, 2);
    expect(gm.roleInfo()).toEqual({ role: 'BACKUP', term: 4, leaderId: 2, ready: false });
    await expect(gm.propose({ type: 'NoOp', payload: {} })).rejects.toMatchObject({
      leaderId: 2,
      reason: 'NOT_LEADER',
    });
  });
});
