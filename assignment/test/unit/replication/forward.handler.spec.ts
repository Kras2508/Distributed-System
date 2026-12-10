import { ForwardHandler } from '../../../src/replication/forward.handler';
import {
  NotLeaderError,
  type ActionLogPort,
  type LogEntry,
  type ProposedEntry,
  type ProposeResult,
  type RoleInfo,
} from '../../../src/shared/ports/action-log.port';
import type { ProcessedLookup, ProcessedResult } from '../../../src/shared/ports/hooks.port';
import type { ForwardArgs } from '../../../src/shared/types/envelope';

function makeStubActionLog(initialRole: RoleInfo): {
  actionLog: ActionLogPort;
  proposeMock: jest.Mock<Promise<ProposeResult>, [ProposedEntry]>;
  setRole: (next: RoleInfo) => void;
} {
  let currentRole = initialRole;
  const proposeMock = jest.fn<Promise<ProposeResult>, [ProposedEntry]>();
  const actionLog: ActionLogPort = {
    propose: proposeMock,
    onCommitted(_handler: (entry: LogEntry) => void) {
      return undefined;
    },
    onRoleChanged(_handler: (info: RoleInfo) => void) {
      return undefined;
    },
    lastApplied() {
      return 0;
    },
    roleInfo() {
      return currentRole;
    },
  };
  return {
    actionLog,
    proposeMock,
    setRole(next: RoleInfo) {
      currentRole = next;
    },
  };
}

function makeCommand(requestId?: string): ForwardArgs {
  return {
    type: 'CastVote',
    requestId,
    clientId: 'c1',
    clientSeq: 1,
    payload: { targetId: 'p2' },
  };
}

describe('UT-M4-05 ForwardHandler', () => {
  it('UT-M4-05 returns NOT_LEADER on backup and NOT_READY on unready GM without calling propose', async () => {
    const processed = new Map<string, ProcessedResult>();
    const lookupProcessed: ProcessedLookup = (id) => processed.get(id);
    const { actionLog, proposeMock, setRole } = makeStubActionLog({
      role: 'BACKUP',
      term: 2,
      leaderId: 3,
      ready: false,
    });
    const handler = new ForwardHandler({ actionLog, lookupProcessed });

    const backupReply = await handler.handleForward(makeCommand('req-backup'));
    expect(backupReply).toEqual({ ok: false, reason: 'NOT_LEADER', leaderId: 3 });

    setRole({ role: 'GM', term: 3, leaderId: 1, ready: false });
    const unreadyReply = await handler.handleForward(makeCommand('req-unready'));
    expect(unreadyReply).toEqual({ ok: false, reason: 'NOT_READY', leaderId: 1 });
    expect(proposeMock).not.toHaveBeenCalled();
  });

  it('UT-M4-05 concurrent calls with same requestId while propose() is pending share the SAME promise and call propose once', async () => {
    const processed = new Map<string, ProcessedResult>();
    const lookupProcessed: ProcessedLookup = (id) => processed.get(id);
    const { actionLog, proposeMock } = makeStubActionLog({
      role: 'GM',
      term: 4,
      leaderId: 1,
      ready: true,
    });

    let resolvePropose!: (res: ProposeResult) => void;
    proposeMock.mockImplementationOnce(() => new Promise<ProposeResult>((resolve) => {
      resolvePropose = resolve;
    }));

    const handler = new ForwardHandler({ actionLog, lookupProcessed });
    const cmd = makeCommand('req-inflight');

    const p1 = handler.handleForward(cmd);
    const p2 = handler.handleForward(cmd);

    expect(p1).toBe(p2);
    expect(proposeMock).toHaveBeenCalledTimes(1);

    resolvePropose({ offset: 12, term: 4 });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ ok: true, offset: 12 });
    expect(r2).toEqual({ ok: true, offset: 12 });
  });

  it('UT-M4-05 already-committed requestId hits lookupProcessed and returns { ok: true, offset, duplicate: true } without proposing', async () => {
    const processed = new Map<string, ProcessedResult>([
      ['req-done', { ok: true, offset: 7 }],
    ]);
    const lookupProcessed = jest.fn<ProcessedResult | undefined, [string]>((id) => processed.get(id));
    const { actionLog, proposeMock } = makeStubActionLog({
      role: 'GM',
      term: 4,
      leaderId: 1,
      ready: true,
    });
    const handler = new ForwardHandler({ actionLog, lookupProcessed });

    const reply = await handler.handleForward(makeCommand('req-done'));
    expect(reply).toEqual({ ok: true, offset: 7, duplicate: true });
    expect(lookupProcessed).toHaveBeenCalledWith('req-done');
    expect(proposeMock).not.toHaveBeenCalled();
  });

  it('UT-M4-05 already-committed rejected requestId returns { ok: false, offset, duplicate: true, reason: REJECTED:... }', async () => {
    const processed = new Map<string, ProcessedResult>([
      ['req-stale', { ok: false, offset: 9, reason: 'STALE' }],
      ['req-prefixed', { ok: false, offset: 10, reason: 'REJECTED:WRONG_PHASE' }],
      ['req-noreason', { ok: false, offset: 11 }],
    ]);
    const lookupProcessed: ProcessedLookup = (id) => processed.get(id);
    const { actionLog, proposeMock } = makeStubActionLog({
      role: 'GM',
      term: 4,
      leaderId: 1,
      ready: true,
    });
    const handler = new ForwardHandler({ actionLog, lookupProcessed });

    expect(await handler.handleForward(makeCommand('req-stale'))).toEqual({
      ok: false,
      offset: 9,
      duplicate: true,
      reason: 'REJECTED:STALE',
    });
    expect(await handler.handleForward(makeCommand('req-prefixed'))).toEqual({
      ok: false,
      offset: 10,
      duplicate: true,
      reason: 'REJECTED:WRONG_PHASE',
    });
    expect(await handler.handleForward(makeCommand('req-noreason'))).toEqual({
      ok: false,
      offset: 11,
      duplicate: true,
      reason: 'REJECTED:UNKNOWN',
    });
    expect(proposeMock).not.toHaveBeenCalled();
  });

  it('UT-M4-05 propose() throwing NotLeaderError mid-flight returns failure reply and clears inFlight so retry works', async () => {
    const processed = new Map<string, ProcessedResult>();
    const lookupProcessed: ProcessedLookup = (id) => processed.get(id);
    const { actionLog, proposeMock } = makeStubActionLog({
      role: 'GM',
      term: 4,
      leaderId: 1,
      ready: true,
    });

    proposeMock
      .mockRejectedValueOnce(new NotLeaderError(2, 'NOT_LEADER'))
      .mockResolvedValueOnce({ offset: 15, term: 5 });

    const handler = new ForwardHandler({ actionLog, lookupProcessed });
    const cmd = makeCommand('req-retry');

    const first = await handler.handleForward(cmd);
    expect(first).toEqual({ ok: false, reason: 'NOT_LEADER', leaderId: 2 });

    const second = await handler.handleForward(cmd);
    expect(second).toEqual({ ok: true, offset: 15 });
    expect(proposeMock).toHaveBeenCalledTimes(2);
  });

  it('UT-M4-05 fresh execution reflects rejected lookupProcessed without duplicate flag and rethrows non-NotLeaderError while clearing inFlight', async () => {
    const processed = new Map<string, ProcessedResult>();
    const lookupProcessed: ProcessedLookup = (id) => processed.get(id);
    const { actionLog, proposeMock } = makeStubActionLog({
      role: 'GM',
      term: 4,
      leaderId: 1,
      ready: true,
    });

    proposeMock
      .mockImplementationOnce(async () => {
        processed.set('req-fresh-rej', { ok: false, offset: 20, reason: 'BAD_TARGET' });
        return { offset: 20, term: 4 };
      })
      .mockRejectedValueOnce(new Error('disk failure'))
      .mockResolvedValueOnce({ offset: 21, term: 4 });

    const handler = new ForwardHandler({ actionLog, lookupProcessed });

    const freshRejected = await handler.handleForward(makeCommand('req-fresh-rej'));
    expect(freshRejected).toEqual({ ok: false, offset: 20, reason: 'REJECTED:BAD_TARGET' });
    expect(freshRejected.duplicate).toBeUndefined();

    await expect(handler.handleForward(makeCommand('req-err'))).rejects.toThrow('disk failure');
    const afterErr = await handler.handleForward(makeCommand('req-err'));
    expect(afterErr).toEqual({ ok: true, offset: 21 });

    // Command without requestId executes propose directly.
    proposeMock.mockResolvedValueOnce({ offset: 22, term: 4 });
    const noIdReply = await handler.handleForward(makeCommand(undefined));
    expect(noIdReply).toEqual({ ok: true, offset: 22 });
  });
});
