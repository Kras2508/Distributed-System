import { AppliedTracker } from '../../../src/gateway/applied-tracker';
import { ClusterWatch, type ClusterStatus } from '../../../src/gateway/cluster-watch';
import { CommandForwarder, type Clock } from '../../../src/gateway/command-forwarder';
import { FakeActionLog } from '../../../src/replication/fake-action-log';
import type { ProposedEntry } from '../../../src/shared/ports/action-log.port';
import type { ForwardPort } from '../../../src/shared/ports/forward.port';
import type { ProcessedResult } from '../../../src/shared/ports/hooks.port';
import type { ForwardArgs, ForwardReply, WhoIsGMReply } from '../../../src/shared/types/envelope';

const CMD: ProposedEntry = { type: 'CastVote', requestId: 'p1-4', clientId: 'p1', clientSeq: 4, payload: { targetId: 'p2' } };

/**
 * Virtual clock: short sleeps (retries) advance time instantly and run an optional hook; long sleeps (the
 * apply-wait deadline) stay pending until the test calls expire(), so a test decides when the deadline passes.
 */
function virtualClock(onSleep: (now: number) => void = () => undefined): Clock & { t: number; expire: () => void } {
  const long: (() => void)[] = [];
  const c = {
    t: 0,
    now: () => c.t,
    sleep: async (ms: number) => {
      if (ms >= 1000) return new Promise<void>((resolve) => long.push(() => ((c.t += ms), resolve())));
      c.t += ms;
      onSleep(c.t);
    },
    expire: () => long.splice(0).forEach((f) => f()),
  };
  return c;
}

class FakeForward implements ForwardPort {
  calls: { to: number; cmd: ForwardArgs }[] = [];
  whoCalls: number[] = [];
  whoTimeouts: number[] = [];
  onWho?: (timeoutMs: number) => void;
  constructor(
    private readonly reply: (to: number, n: number) => ForwardReply,
    private readonly who: (ask: number) => WhoIsGMReply | null = () => null,
  ) {}
  async forward(to: number, cmd: ForwardArgs): Promise<ForwardReply> {
    this.calls.push({ to, cmd });
    return this.reply(to, this.calls.length);
  }
  async whoIsGM(ask: number, timeoutMs: number): Promise<WhoIsGMReply | null> {
    this.whoCalls.push(ask);
    this.whoTimeouts.push(timeoutMs);
    this.onWho?.(timeoutMs);
    return this.who(ask);
  }
}

function setup(opts: { log: FakeActionLog; forward: ForwardPort; clock: Clock; results?: Map<string, ProcessedResult> }) {
  const applied = new AppliedTracker();
  const results = opts.results ?? new Map<string, ProcessedResult>();
  const fwd = new CommandForwarder({
    selfId: 1,
    actionLog: opts.log,
    forward: opts.forward,
    peers: [2, 3, 4, 5],
    applied,
    resultOf: (id) => results.get(id),
    clock: opts.clock,
  });
  return { fwd, applied, results };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('UT-M8-02 CommandForwarder', () => {
  it('UT-M8-02 on a ready GM it proposes locally and acks only after this node applied the offset', async () => {
    const log = new FakeActionLog({ nodeId: 1 });
    const forward = new FakeForward(() => ({ ok: false }));
    const { fwd, applied, results } = setup({ log, forward, clock: virtualClock() });
    let settled = false;
    const ack = fwd.submit(CMD).then((a) => ((settled = true), a));
    await flush();
    const offset = log.entries().find((e) => e.requestId === CMD.requestId)!.offset;
    expect(settled).toBe(false);
    results.set(CMD.requestId!, { offset, ok: true });
    applied.notify(offset);
    expect(await ack).toEqual({ ok: true, offset });
    expect(forward.calls).toHaveLength(0);
  });

  it('UT-M8-02 on the GM a duplicate of a processed requestId returns the old offset and appends nothing', async () => {
    const log = new FakeActionLog({ nodeId: 1 });
    const { fwd, applied, results } = setup({ log, forward: new FakeForward(() => ({ ok: false })), clock: virtualClock() });
    const first = fwd.submit(CMD);
    await flush();
    const offset = log.entries().find((e) => e.requestId === CMD.requestId)!.offset;
    results.set(CMD.requestId!, { offset, ok: true });
    applied.notify(offset);
    expect(await first).toEqual({ ok: true, offset });
    const before = log.entries().length;
    expect(await fwd.submit({ ...CMD })).toEqual({ ok: true, offset }); // the client's retry, same requestId
    expect(log.entries()).toHaveLength(before);
    expect(log.entries().filter((e) => e.requestId === CMD.requestId)).toHaveLength(1);
  });

  it('UT-M8-02 on the GM two concurrent submits of one requestId make one proposal', async () => {
    const log = new FakeActionLog({ nodeId: 1, autoApply: false });
    const { fwd, applied, results } = setup({ log, forward: new FakeForward(() => ({ ok: false })), clock: virtualClock() });
    const a = fwd.submit(CMD);
    const b = fwd.submit({ ...CMD });
    await flush();
    expect(log.entries().filter((e) => e.requestId === CMD.requestId)).toHaveLength(1);
    const offset = log.entries().find((e) => e.requestId === CMD.requestId)!.offset;
    results.set(CMD.requestId!, { offset, ok: true });
    log.flushApplied();
    applied.notify(offset);
    expect(await a).toEqual({ ok: true, offset });
    expect(await b).toEqual({ ok: true, offset });
  });

  it('UT-M8-02 on a backup it forwards to the leader and reports the rule rejection recorded by apply', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'BACKUP', term: 1, leaderId: 2 } });
    const forward = new FakeForward(() => ({ ok: true, offset: 9 }));
    const { fwd, applied, results } = setup({ log, forward, clock: virtualClock() });
    results.set(CMD.requestId!, { offset: 9, ok: false, reason: 'WRONG_PHASE' });
    applied.notify(9);
    expect(await fwd.submit(CMD)).toEqual({ ok: false, offset: 9, reason: 'WRONG_PHASE' });
    expect(forward.calls).toEqual([{ to: 2, cmd: CMD }]);
  });

  it('UT-M8-02 NOT_LEADER with a hint → retries the hinted leader with the SAME requestId', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'BACKUP', term: 1, leaderId: 2 } });
    const forward = new FakeForward((to) => (to === 2 ? { ok: false, reason: 'NOT_LEADER', leaderId: 3 } : { ok: true, offset: 5 }));
    const clock = virtualClock();
    const { fwd, applied, results } = setup({ log, forward, clock });
    results.set(CMD.requestId!, { offset: 5, ok: true });
    applied.notify(5);
    expect(await fwd.submit(CMD)).toEqual({ ok: true, offset: 5 });
    expect(forward.calls.map((c) => c.to)).toEqual([2, 3]);
    expect(forward.calls.every((c) => c.cmd.requestId === CMD.requestId && c.cmd.clientSeq === 4)).toBe(true);
    expect(clock.t).toBe(200);
  });

  it('UT-M8-02 no known GM → asks WhoIsGM every 200 ms and gives up with TIMEOUT after 5 s', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'CANDIDATE', term: 2, leaderId: null } });
    const forward = new FakeForward(() => ({ ok: false, reason: 'NOT_LEADER' }));
    const clock = virtualClock();
    const { fwd } = setup({ log, forward, clock });
    expect(await fwd.submit(CMD)).toEqual({ ok: false, reason: 'TIMEOUT' });
    expect(clock.t).toBe(5000);
    // 24 retry rounds × 4 peers; at t = 5000 the deadline is reached so no peer is asked any more.
    expect(forward.whoCalls).toHaveLength(24 * 4);
    expect(forward.calls).toHaveLength(0);
  });

  it('UT-M8-02 finds the new GM through WhoIsGM after an election and then succeeds', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'CANDIDATE', term: 2, leaderId: null } });
    let elected = false;
    const forward = new FakeForward(
      () => ({ ok: true, offset: 12 }),
      (ask) => (elected && ask === 3 ? { leaderId: 4, term: 3 } : null),
    );
    const clock = virtualClock((t) => (elected = t >= 1000));
    const { fwd, applied, results } = setup({ log, forward, clock });
    results.set(CMD.requestId!, { offset: 12, ok: true });
    applied.notify(12);
    expect(await fwd.submit(CMD)).toEqual({ ok: true, offset: 12 });
    expect(forward.calls).toEqual([{ to: 4, cmd: CMD }]);
    expect(clock.t).toBe(1000);
  });

  it('UT-M8-02 a GM still waiting for its NoOp holds the command until ready (never proposes early)', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'GM', term: 1, ready: false } });
    const proposeSpy = jest.spyOn(log, 'propose');
    const clock = virtualClock((t) => t === 600 && log.commitNoOp());
    const { fwd, applied, results } = setup({ log, forward: new FakeForward(() => ({ ok: false })), clock });
    const ack = fwd.submit(CMD);
    await flush();
    const offset = log.entries().find((e) => e.requestId === CMD.requestId)!.offset;
    results.set(CMD.requestId!, { offset, ok: true });
    applied.notify(offset);
    const result = await ack;
    expect(result.ok).toBe(true);
    expect(proposeSpy).toHaveBeenCalledTimes(1);
    expect(clock.t).toBe(600);
  });

  it('UT-M8-02 REJECTED:<code> from the GM is returned to the client without retrying', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'BACKUP', term: 1, leaderId: 2 } });
    const forward = new FakeForward(() => ({ ok: false, reason: 'REJECTED:BAD_TOKEN' }));
    const { fwd } = setup({ log, forward, clock: virtualClock() });
    expect(await fwd.submit(CMD)).toEqual({ ok: false, reason: 'BAD_TOKEN' });
    expect(forward.calls).toHaveLength(1);
  });
});

describe('UT-M8-02 CommandForwarder never answers a false OK', () => {
  it('UT-M8-02 committed but this node never applies it before the deadline → TIMEOUT (not OK), waiter cleaned up', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'BACKUP', term: 1, leaderId: 2 } });
    const clock = virtualClock();
    const { fwd, applied } = setup({ log, forward: new FakeForward(() => ({ ok: true, offset: 30 })), clock });
    const ack = fwd.submit(CMD);
    await flush();
    expect(applied.pending()).toBe(1);
    clock.expire();
    expect(await ack).toEqual({ ok: false, offset: 30, reason: 'TIMEOUT' });
    expect(applied.pending()).toBe(0);
  });

  it('UT-M8-02 applied but no result recorded for the requestId → NO_RESULT instead of OK', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'BACKUP', term: 1, leaderId: 2 } });
    const { fwd, applied } = setup({ log, forward: new FakeForward(() => ({ ok: true, offset: 7 })), clock: virtualClock() });
    applied.notify(7);
    expect(await fwd.submit(CMD)).toEqual({ ok: false, offset: 7, reason: 'NO_RESULT' });
  });

  it('UT-M8-02 slow WhoIsGM peers never push the answer past the 5 s deadline', async () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'CANDIDATE', term: 2, leaderId: null } });
    const forward = new FakeForward(() => ({ ok: false }));
    const clock = virtualClock();
    forward.onWho = (timeoutMs) => (clock.t += timeoutMs);
    const { fwd } = setup({ log, forward, clock });
    expect(await fwd.submit(CMD)).toEqual({ ok: false, reason: 'TIMEOUT' });
    expect(clock.t).toBeLessThanOrEqual(5000);
    expect(forward.whoTimeouts.every((ms) => ms > 0 && ms <= 500)).toBe(true);
  });
});

describe('UT-M8-02 ClusterWatch and AppliedTracker', () => {
  function fakeTimers() {
    const pending: { fn: () => void; ms: number }[] = [];
    return {
      pending,
      setTimeout: (fn: () => void, ms: number) => pending.push({ fn, ms }),
      clearTimeout: () => pending.splice(0),
      fire: () => pending.splice(0).forEach((p) => p.fn()),
    };
  }

  it('UT-M8-02 reports waiting only after 1 s without a GM, and ok again once a GM is known', () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'BACKUP', term: 1, leaderId: 2 } });
    const seen: ClusterStatus[] = [];
    const timers = fakeTimers();
    const watch = new ClusterWatch((s) => seen.push(s), timers);
    watch.attach(log);
    log.setRole({ role: 'CANDIDATE', term: 2 });
    expect(timers.pending.map((p) => p.ms)).toEqual([1000]);
    expect(seen).toEqual([]);
    timers.fire();
    expect(seen).toEqual(['waiting']);
    log.replicateCommitted({ type: 'NoOp', payload: {} }, 3, 4);
    expect(seen).toEqual(['waiting', 'ok']);
    expect(watch.current()).toBe('ok');
  });

  it('UT-M8-02 a short election (< 1 s) never reports waiting', () => {
    const log = new FakeActionLog({ nodeId: 1, initialRole: { role: 'BACKUP', term: 1, leaderId: 2 } });
    const seen: ClusterStatus[] = [];
    const timers = fakeTimers();
    new ClusterWatch((s) => seen.push(s), timers).attach(log);
    log.setRole({ role: 'CANDIDATE', term: 2 });
    log.replicateCommitted({ type: 'NoOp', payload: {} }, 3, 4);
    expect(timers.pending).toHaveLength(0);
    expect(seen).toEqual([]);
  });

  it('UT-M8-02 AppliedTracker resolves waiters only when their offset is reached, in any notify pattern', async () => {
    const t = new AppliedTracker(3);
    const order: number[] = [];
    void t.wait(2).then(() => order.push(2));
    void t.wait(5).then(() => order.push(5));
    void t.wait(8).then(() => order.push(8));
    await flush();
    expect(order).toEqual([2]);
    t.notify(6);
    t.notify(4);
    await flush();
    expect(order).toEqual([2, 5]);
    expect(t.lastApplied).toBe(6);
    expect(t.pending()).toBe(1);
  });
});
