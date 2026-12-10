import 'reflect-metadata';
import { type DynamicModule, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ADMIN_DEPS, AdminController, type AdminDeps, KILL_DELAY_MS } from '../../../src/admin/admin.controller';
import { CommittedLog, KillAfterSwitch } from '../../../src/admin/committed-log';
import { FakeActionLog } from '../../../src/replication/fake-action-log';
import type { LogEntry } from '../../../src/shared/ports/action-log.port';
import type { FaultInjectorPort, FaultRules } from '../../../src/shared/ports/fault-injector.port';
import type { NodeStatus } from '../../../src/shared/types/status';

class FakeFaults implements FaultInjectorPort {
  calls: [string, unknown][] = [];
  r: FaultRules = { dropPct: 0, delayMs: 0, reachable: null, pausedUntil: 0 };
  rules() { return this.r; }
  setDrop(pct: number) { this.calls.push(['drop', pct]); this.r.dropPct = pct; }
  setDelay(ms: number) { this.calls.push(['delay', ms]); this.r.delayMs = ms; }
  partition(reachable: number[]) { this.calls.push(['partition', reachable]); this.r.reachable = new Set(reachable); }
  pause(seconds: number) { this.calls.push(['pause', seconds]); this.r.pausedUntil = 1000 * seconds; }
  heal() { this.calls.push(['heal', null]); this.r = { dropPct: 0, delayMs: 0, reachable: null, pausedUntil: 0 }; }
  decide() { return 0; }
}

const STATUS: NodeStatus = {
  nodeId: 2, role: 'GM', term: 3, leaderId: 2, ready: true, lastOffset: 9, commitOffset: 9, lastApplied: 9, stateHash: 'abc', lamport: 77, peers: [],
};

const entry = (offset: number, extra: Partial<LogEntry> = {}): LogEntry =>
  ({ type: 'NoOp', payload: {}, offset, term: 3, ...extra }) as LogEntry;

function deps() {
  const faults = new FakeFaults();
  const timers: [() => void, number][] = [];
  const d = {
    status: () => STATUS,
    faults,
    log: (from: number) => [entry(1, { lamport: 5 }), entry(2, { requestId: 'r', clientId: 'c' })].filter((e) => e.offset >= from),
    killAfter: jest.fn(),
    exit: jest.fn(),
    setTimeout: (fn: () => void, ms: number) => timers.push([fn, ms]),
  } satisfies AdminDeps;
  return { d, faults, timers, ctl: new AdminController(d) };
}

describe('UT-M9-01 AdminController (docs/08 §8.3)', () => {
  it('UT-M9-01 fault endpoints call the FaultInjectorPort with the body values and return the rules', () => {
    const { ctl, faults } = deps();
    expect(ctl.drop({ pct: 30 })).toEqual(expect.objectContaining({ ok: true, dropPct: 30 }));
    ctl.delay({ ms: 200 });
    ctl.pause({ seconds: 5 });
    expect(ctl.partition({ reachable: [3, 1, 2] }).reachable).toEqual([1, 2, 3]);
    expect(ctl.heal()).toEqual({ ok: true, dropPct: 0, delayMs: 0, reachable: null, pausedUntil: 0 });
    expect(faults.calls).toEqual([['drop', 30], ['delay', 200], ['pause', 5], ['partition', [3, 1, 2]], ['heal', null]]);
  });

  it('UT-M9-01 invalid bodies are 400 and never reach the port', () => {
    const { ctl, faults, d } = deps();
    expect(() => ctl.drop({ pct: 101 })).toThrow('pct must be in [0, 100]');
    expect(() => ctl.drop({ pct: '5' })).toThrow('pct');
    expect(() => ctl.delay({ ms: -1 })).toThrow('ms must be');
    expect(() => ctl.delay({ ms: 1.5 })).toThrow('ms must be');
    expect(() => ctl.pause({ seconds: 0 })).toThrow('seconds');
    expect(() => ctl.partition({ reachable: [1, 'x'] })).toThrow('reachable');
    expect(() => ctl.partition({})).toThrow('reachable');
    expect(() => ctl.killAfter({ entryType: 'rm -rf' })).toThrow('entryType');
    expect(() => ctl.killAfter({ entryType: 'NightResolvd' })).toThrow('entryType must be one of');
    expect(() => ctl.log('-1')).toThrow('from');
    expect(faults.calls).toEqual([]);
    expect(d.killAfter).not.toHaveBeenCalled();
  });

  it('UT-M9-01 kill exits with code 1 after 50 ms; kill-after arms the switch and heal disarms it', () => {
    const { ctl, timers, d } = deps();
    expect(ctl.kill()).toEqual({ ok: true });
    expect(d.exit).not.toHaveBeenCalled();
    expect(timers[0][1]).toBe(KILL_DELAY_MS);
    timers[0][0]();
    expect(d.exit).toHaveBeenCalledWith(1);
    expect(ctl.killAfter({ entryType: 'NightResolved' })).toEqual({ ok: true, entryType: 'NightResolved' });
    ctl.heal();
    expect(d.killAfter.mock.calls).toEqual([['NightResolved'], [null]]);
  });

  it('UT-M9-01 status is the core status; log lines carry nodeId and the lamport recorded with the entry', () => {
    const { ctl } = deps();
    expect(ctl.status()).toBe(STATUS);
    expect(ctl.log().entries).toEqual([
      { nodeId: 2, lamport: 5, offset: 1, term: 3, type: 'NoOp', payload: {} },
      { nodeId: 2, lamport: 0, offset: 2, term: 3, type: 'NoOp', requestId: 'r', clientId: 'c', payload: {} },
    ]);
    expect(ctl.log('2').entries.map((e) => e.offset)).toEqual([2]);
  });

  it('UT-M9-01 routes over real HTTP: GET /status, GET /log?from, POST /fault/drop, 400 on a bad body', async () => {
    const { d, faults } = deps();
    @Module({})
    class M {}
    const mod: DynamicModule = { module: M, controllers: [AdminController], providers: [{ provide: ADMIN_DEPS, useValue: d }] };
    const http = await NestFactory.create(mod, { logger: false });
    await http.listen(0, '127.0.0.1');
    const url = await http.getUrl();
    try {
      expect(await (await fetch(`${url}/status`)).json()).toEqual(STATUS);
      expect((await (await fetch(`${url}/log?from=2`)).json()).entries).toHaveLength(1);
      const post = (path: string, body: unknown) =>
        fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect((await post('/fault/drop', { pct: 10 })).status).toBe(200);
      expect((await post('/fault/drop', { pct: 500 })).status).toBe(400);
      expect(faults.calls).toEqual([['drop', 10]]);
    } finally {
      await http.close();
    }
  });
});

describe('UT-M9-01 CommittedLog and KillAfterSwitch', () => {
  it('UT-M9-01 CommittedLog keeps the newest entries in order and filters by offset', () => {
    let now = 40;
    const log = new CommittedLog(() => now, 3);
    for (let i = 1; i <= 5; i += 1) log.record(entry(i));
    expect(log.from(0).map((e) => e.offset)).toEqual([3, 4, 5]);
    expect(log.from(5).map((e) => e.offset)).toEqual([5]);
    log.record(entry(6, { lamport: 9 }));
    now = 99;
    expect(log.from(5).map((e) => e.lamport)).toEqual([40, 9]);
  });

  it('UT-M9-01 kill-after exits right after the GM proposes the armed type, never on a backup or another type', async () => {
    const exit = jest.fn();
    const sw = new KillAfterSwitch(exit);
    const gm = new FakeActionLog({ nodeId: 1 });
    const wrapped = sw.wrap(gm);
    const committed: number[] = [];
    wrapped.onCommitted((e) => committed.push(e.offset));
    const roles: string[] = [];
    wrapped.onRoleChanged((r) => roles.push(r.role));
    await wrapped.propose({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } });
    sw.arm('NightResolved');
    expect(sw.current).toBe('NightResolved');
    await wrapped.propose({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } });
    expect(exit).not.toHaveBeenCalled();
    await wrapped.propose({ type: 'NightResolved', payload: { round: 1, killed: null } } as never);
    expect(exit).toHaveBeenCalledWith(1);
    expect(committed.length).toBeGreaterThan(0);
    expect(wrapped.lastApplied()).toBe(gm.lastApplied());
    expect(wrapped.roleInfo()).toEqual(gm.roleInfo());

    const backupExit = jest.fn();
    const backupSwitch = new KillAfterSwitch(backupExit);
    backupSwitch.arm('NightResolved');
    const backup = backupSwitch.wrap(new FakeActionLog({ nodeId: 2, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } }));
    await expect(backup.propose({ type: 'NightResolved', payload: { round: 1, killed: null } } as never)).rejects.toThrow();
    expect(backupExit).not.toHaveBeenCalled();

    const notReadyExit = jest.fn();
    const notReady = new KillAfterSwitch(notReadyExit);
    notReady.arm('NightResolved');
    const port = notReady.wrap({
      ...gm,
      propose: () => Promise.reject(new Error('NOT_READY')),
      onCommitted: () => undefined,
      onRoleChanged: () => undefined,
      lastApplied: () => 0,
      roleInfo: () => ({ role: 'GM', term: 2, leaderId: 1, ready: false }),
    });
    await expect(port.propose({ type: 'NightResolved', payload: { round: 1, killed: null } } as never)).rejects.toThrow('NOT_READY');
    expect(notReadyExit).not.toHaveBeenCalled();
  });
});
