import type { PhaseTimers } from '../../../src/game/phase-controller';
import { GameNode } from '../../../src/gateway/game-node';
import { FakeActionLog } from '../../../src/replication/fake-action-log';
import type { ActionLogPort, LogEntry, ProposedEntry, RoleInfo } from '../../../src/shared/ports/action-log.port';
import type { RoleCard } from '../../../src/shared/types/entries';

const DEADLINES = { NIGHT: 30000, DAY: 60000 };
const PLAYERS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];

class FakeTimers implements PhaseTimers {
  pending: { id: number; fn: () => void; ms: number }[] = [];
  private next = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.pending.push({ id, fn, ms });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.pending = this.pending.filter((p) => p.id !== handle);
  }
  fireAll(): void {
    const due = this.pending.splice(0);
    due.forEach((p) => p.fn());
  }
}

const flush = () => new Promise((r) => setImmediate(r));
let seq = 0;
const cmd = (clientId: string, type: ProposedEntry['type'], payload: unknown): ProposedEntry =>
  ({ type, payload, clientId, clientSeq: ++seq, requestId: `${clientId}-${seq}` }) as ProposedEntry;

async function gmNode() {
  const log = new FakeActionLog({ nodeId: 1 });
  const timers = new FakeTimers();
  const node = new GameNode();
  await node.attach({ actionLog: log, deadlines: DEADLINES, timers });
  return { log, timers, node };
}

async function startGame(log: FakeActionLog) {
  for (const p of PLAYERS) await log.propose(cmd(p, 'PlayerJoined', { playerId: p, name: p, tokenHash: 'h' }));
  await log.propose(cmd('p1', 'GameStarted', { seed: 7, requestedBy: 'p1' }));
  await flush();
}

const types = (log: FakeActionLog) => log.entries().map((e) => e.type);
const sysEntries = (log: FakeActionLog) => log.entries().filter((e) => !e.requestId && e.type !== 'NoOp');

function byRole(node: GameNode, role: RoleCard): string[] {
  return [...node.state.players.values()].filter((p) => p.role === role && p.alive).map((p) => p.playerId).sort();
}

describe('UT-M6-01 PhaseController barrier and deadline', () => {
  it('UT-M6-01 after GameStarted the GM opens night 1 with the configured deadline and arms one timer', async () => {
    const { log, timers, node } = await gmNode();
    await startGame(log);
    expect(sysEntries(log).map((e) => [e.type, e.payload])).toEqual([['PhaseStarted', { phase: 'NIGHT', round: 1, deadlineMs: 30000 }]]);
    expect(node.state.phase).toBe('NIGHT');
    expect(timers.pending.map((p) => p.ms)).toEqual([30000]);
  });

  it('UT-M6-01 all night roles acted → PhaseClosed{all}, NightResolved from the applied actions, then day 1', async () => {
    const { log, node, timers } = await gmNode();
    await startGame(log);
    const [wolf] = byRole(node, 'WOLF');
    const [guard] = byRole(node, 'GUARD');
    const [seer] = byRole(node, 'SEER');
    const [v1, v2] = byRole(node, 'VILLAGER');
    await log.propose(cmd(wolf, 'NightAction', { kind: 'kill', targetId: v1 }));
    await log.propose(cmd(guard, 'NightAction', { kind: 'protect', targetId: v2 }));
    expect(types(log)).not.toContain('PhaseClosed');
    await log.propose(cmd(seer, 'NightAction', { kind: 'inspect', targetId: wolf }));
    await flush();
    const sys = sysEntries(log).map((e) => e.type);
    expect(sys).toEqual(['PhaseStarted', 'PhaseClosed', 'NightResolved', 'PhaseStarted']);
    const closed = log.entries().find((e) => e.type === 'PhaseClosed') as LogEntry<'PhaseClosed'>;
    expect(closed.payload).toEqual({ phase: 'NIGHT', round: 1, reason: 'all' });
    const resolved = log.entries().find((e) => e.type === 'NightResolved') as LogEntry<'NightResolved'>;
    expect(resolved.payload).toEqual({ round: 1, deaths: [v1], seerResult: { seerId: seer, targetId: wolf, isWolf: true } });
    expect(node.state).toEqual(expect.objectContaining({ phase: 'DAY', round: 1 }));
    expect(timers.pending.map((p) => p.ms)).toEqual([60000]);
  });

  it('UT-M6-01 deadline expiry → PhaseClosed{timeout} with only the actions already applied', async () => {
    const { log, timers, node } = await gmNode();
    await startGame(log);
    const [wolf] = byRole(node, 'WOLF');
    const [v1] = byRole(node, 'VILLAGER');
    await log.propose(cmd(wolf, 'NightAction', { kind: 'kill', targetId: v1 }));
    timers.fireAll();
    await flush();
    const closed = log.entries().find((e) => e.type === 'PhaseClosed') as LogEntry<'PhaseClosed'>;
    expect(closed.payload.reason).toBe('timeout');
    expect((log.entries().find((e) => e.type === 'NightResolved') as LogEntry<'NightResolved'>).payload.deaths).toEqual([v1]);
  });

  it('UT-M6-01 a backup (or a GM not yet ready) never proposes and never arms a timer', async () => {
    const log = new FakeActionLog({ nodeId: 2, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } });
    const timers = new FakeTimers();
    const node = new GameNode();
    await node.attach({ actionLog: log, deadlines: DEADLINES, timers });
    const spy = jest.spyOn(log, 'propose');
    for (const p of PLAYERS) log.replicateCommitted(cmd(p, 'PlayerJoined', { playerId: p, name: p, tokenHash: 'h' }), 1, 1);
    log.replicateCommitted(cmd('p1', 'GameStarted', { seed: 7, requestedBy: 'p1' }), 1, 1);
    await flush();
    expect(spy).not.toHaveBeenCalled();
    expect(timers.pending).toHaveLength(0);
    expect(node.state.seed).toBe(7);
  });

  it('UT-M6-01 the game ends with GameEnded when a win condition holds after a result', async () => {
    const { log, node } = await gmNode();
    await startGame(log);
    const [wolf] = byRole(node, 'WOLF');
    const [guard] = byRole(node, 'GUARD');
    const [seer] = byRole(node, 'SEER');
    await log.propose(cmd(wolf, 'NightAction', { kind: 'kill', targetId: guard }));
    await log.propose(cmd(guard, 'NightAction', { kind: 'protect', targetId: seer }));
    await log.propose(cmd(seer, 'NightAction', { kind: 'inspect', targetId: wolf }));
    await flush();
    const alive = [...node.state.players.values()].filter((p) => p.alive).map((p) => p.playerId);
    for (const voter of alive) await log.propose(cmd(voter, 'CastVote', { targetId: wolf }));
    await flush();
    expect(types(log).slice(-3)).toEqual(['PhaseClosed', 'VoteTallied', 'GameEnded']);
    expect(node.state).toEqual(expect.objectContaining({ phase: 'ENDED', winner: 'VILLAGERS' }));
  });
});

describe('UT-M6-02 PhaseController recovery on a new GM (ADR-03, ADR-04)', () => {
  /** Backup that received an old GM's log, then becomes GM of term 2 and commits its NoOp. */
  async function promote(build: (r: (e: ProposedEntry) => void, roles: () => Record<string, RoleCard>) => void) {
    const log = new FakeActionLog({ nodeId: 3, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } });
    const timers = new FakeTimers();
    const node = new GameNode();
    await node.attach({ actionLog: log, deadlines: DEADLINES, timers });
    const r = (e: ProposedEntry) => log.replicateCommitted(e, 1, 1);
    for (const p of PLAYERS) r(cmd(p, 'PlayerJoined', { playerId: p, name: p, tokenHash: 'h' }));
    r(cmd('p1', 'GameStarted', { seed: 7, requestedBy: 'p1' }));
    r({ type: 'PhaseStarted', payload: { phase: 'NIGHT', round: 1, deadlineMs: 30000 } });
    const roles = () => Object.fromEntries([...node.state.players.values()].map((p) => [p.playerId, p.role!]));
    build(r, roles);
    const before = log.entries().length;
    log.setRole({ role: 'GM', term: 2 });
    expect(timers.pending).toHaveLength(0);
    log.commitNoOp();
    await flush();
    return { log, timers, node, added: log.entries().slice(before + 1) };
  }

  it('UT-M6-02 phase still open → no proposal, the timer restarts with the full deadline', async () => {
    const { added, timers } = await promote(() => undefined);
    expect(added).toEqual([]);
    expect(timers.pending.map((p) => p.ms)).toEqual([30000]);
  });

  it('UT-M6-02 PhaseClosed without NightResolved (old GM died between them) → exactly one NightResolved', async () => {
    const { added, node } = await promote((r, roles) => {
      const wolf = Object.keys(roles()).find((id) => roles()[id] === 'WOLF')!;
      const victim = Object.keys(roles()).find((id) => roles()[id] === 'VILLAGER')!;
      r(cmd(wolf, 'NightAction', { kind: 'kill', targetId: victim }));
      r({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'timeout' } });
    });
    expect(added.map((e) => e.type)).toEqual(['NightResolved', 'PhaseStarted']);
    expect((added[0] as LogEntry<'NightResolved'>).payload.deaths).toHaveLength(1);
    expect(node.state.resolvedNightRounds.has(1)).toBe(true);
  });

  it('UT-M6-02 result committed but the next PhaseStarted missing → proposes only the next phase', async () => {
    const { added } = await promote((r) => {
      r({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } });
      r({ type: 'NightResolved', payload: { round: 1, deaths: [], seerResult: null } });
    });
    expect(added.map((e) => [e.type, e.payload])).toEqual([['PhaseStarted', { phase: 'DAY', round: 1, deadlineMs: 60000 }]]);
  });

  it('UT-M6-02 GameStarted committed but no PhaseStarted → opens night 1', async () => {
    const log = new FakeActionLog({ nodeId: 3, initialRole: { role: 'BACKUP', term: 1, leaderId: 1 } });
    const node = new GameNode();
    await node.attach({ actionLog: log, deadlines: DEADLINES, timers: new FakeTimers() });
    for (const p of PLAYERS) log.replicateCommitted(cmd(p, 'PlayerJoined', { playerId: p, name: p, tokenHash: 'h' }), 1, 1);
    log.replicateCommitted(cmd('p1', 'GameStarted', { seed: 7, requestedBy: 'p1' }), 1, 1);
    log.setRole({ role: 'GM', term: 2, ready: true });
    await flush();
    expect(node.state).toEqual(expect.objectContaining({ phase: 'NIGHT', round: 1 }));
  });

  it('UT-M6-02 losing the GM role clears the phase timer', async () => {
    const { log, timers } = await promote(() => undefined);
    expect(timers.pending).toHaveLength(1);
    log.replicateCommitted({ type: 'NoOp', payload: {} }, 3, 5);
    expect(timers.pending).toHaveLength(0);
  });
  it('UT-M6-02 a GM whose NoOp is not committed yet applies old-term entries but proposes nothing (ADR-03)', async () => {
    let commit: (e: LogEntry) => void = () => undefined;
    const role: RoleInfo = { role: 'GM', term: 2, leaderId: 3, ready: false };
    const proposals: ProposedEntry[] = [];
    const port: ActionLogPort = {
      propose: async (e) => (proposals.push(e), { offset: 99, term: 2 }),
      onCommitted: (h) => (commit = h),
      onRoleChanged: () => undefined,
      lastApplied: () => 0,
      roleInfo: () => ({ ...role }),
    };
    const timers = new FakeTimers();
    const node = new GameNode();
    await node.attach({ actionLog: port, deadlines: DEADLINES, timers });
    let offset = 0;
    const old = (e: ProposedEntry) => commit({ ...e, term: 1, offset: ++offset } as LogEntry);
    for (const p of PLAYERS) old(cmd(p, 'PlayerJoined', { playerId: p, name: p, tokenHash: 'h' }));
    old(cmd('p1', 'GameStarted', { seed: 7, requestedBy: 'p1' }));
    old({ type: 'PhaseStarted', payload: { phase: 'NIGHT', round: 1, deadlineMs: 30000 } });
    old({ type: 'PhaseClosed', payload: { phase: 'NIGHT', round: 1, reason: 'all' } });
    await flush();
    expect(node.state.phaseClosed).toBe(true);
    expect(proposals).toEqual([]);
    expect(timers.pending).toHaveLength(0);
  });
});
