import fc from 'fast-check';
import { HANDLERS } from '../../../src/game/entry-handlers';
import { createInitialGameState, type GameState } from '../../../src/game/game-state';
import { hashState } from '../../../src/game/hash';
import { apply, lookupProcessed, replay } from '../../../src/game/state-machine';
import type { LogEntry } from '../../../src/shared/ports/action-log.port';
import { ENTRY_TYPES, type RoleCard } from '../../../src/shared/types/entries';
import { GameLog, PLAYERS } from './game-log';

const SEED = 42;

/** Lobby with 6 players, game started, first night open. Returns the log and the state after it. */
function startedGame(): { log: GameLog; state: GameState; byRole: (r: RoleCard) => string[] } {
  const log = new GameLog();
  PLAYERS.forEach((p) => log.join(p));
  log.cmd('p1', 'GameStarted', { seed: SEED, requestedBy: 'p1' });
  log.sys('PhaseStarted', { phase: 'NIGHT', round: 1, deadlineMs: 30000 });
  const state = replay(log.entries);
  const byRole = (r: RoleCard) => [...state.players.values()].filter((p) => p.role === r).map((p) => p.playerId).sort();
  return { log, state, byRole };
}

function applyAll(state: GameState, entries: LogEntry[]): GameState {
  return entries.reduce((s, e) => apply(s, e).state, state);
}

describe('UT-M5-02 dedup by requestId and clientSeq', () => {
  it('UT-M5-02 a retried requestId returns the stored result and leaves state unchanged', () => {
    const log = new GameLog();
    const first = log.join('p1');
    const s1 = apply(createInitialGameState(), first).state;
    const retry = log.retry(first);
    const out = apply(s1, retry);
    expect(out.result).toEqual({ ok: true, offset: first.offset });
    expect(out.state).toBe(s1);
    expect(out.events).toEqual([]);
    expect(out.state.players.size).toBe(1);
  });

  it('UT-M5-02 a different requestId with clientSeq ≤ committed seq is Rejected(STALE) and recorded in processed', () => {
    const log = new GameLog();
    const s1 = apply(createInitialGameState(), log.cmd('p1', 'PlayerJoined', { playerId: 'p1', name: 'A', tokenHash: 'h' }, 5)).state;
    const stale = log.cmd('p1', 'PlayerJoined', { playerId: 'p1x', name: 'B', tokenHash: 'h' }, 5);
    const out = apply(s1, { ...stale, requestId: 'other-id' });
    expect(out.result).toEqual({ ok: false, offset: stale.offset, reason: 'STALE' });
    expect(out.state.players.has('p1x')).toBe(false);
    expect(lookupProcessed(out.state, 'other-id')).toEqual({ offset: stale.offset, ok: false, reason: 'STALE' });
  });

  it('UT-M5-02 a rejected entry is still recorded so its retry returns the same rejection', () => {
    const { log, state } = startedGame();
    const vote = log.cmd('p2', 'CastVote', { targetId: 'p3' });
    const out = apply(state, vote);
    expect(out.result.reason).toBe('WRONG_PHASE');
    const again = apply(out.state, log.retry(vote));
    expect(again.result).toEqual(out.result);
    expect(lookupProcessed(again.state, vote.requestId!)).toEqual({ offset: vote.offset, ok: false, reason: 'WRONG_PHASE' });
    expect(lookupProcessed(again.state, 'never-seen')).toBeUndefined();
  });

  it('UT-M5-02 apply never mutates its input state', () => {
    const { log, state } = startedGame();
    const before = hashState(state);
    const [wolf] = [...state.players.values()].filter((p) => p.role === 'WOLF');
    const victim = [...state.players.values()].find((p) => p.role !== 'WOLF')!;
    apply(state, log.cmd(wolf.playerId, 'NightAction', { kind: 'kill', targetId: victim.playerId }));
    expect(hashState(state)).toBe(before);
    expect(state.nightActions.size).toBe(0);
  });
});

describe('UT-M7-06 game rules inside apply', () => {
  it('UT-M7-06 lobby: first player is host, only host may start, 5 players minimum, room closes after start', () => {
    const log = new GameLog();
    ['p1', 'p2', 'p3', 'p4'].forEach((p) => log.join(p));
    let s = replay(log.entries);
    expect(s.hostId).toBe('p1');
    expect(apply(s, log.cmd('p2', 'GameStarted', { seed: 1, requestedBy: 'p2' })).result.reason).toBe('NOT_HOST');
    expect(apply(s, log.cmd('p1', 'GameStarted', { seed: 1, requestedBy: 'p1' })).result.reason).toBe('NOT_ENOUGH_PLAYERS');
    s = applyAll(s, [log.join('p5'), log.cmd('p1', 'GameStarted', { seed: 1, requestedBy: 'p1' })]);
    expect([...s.players.values()].every((p) => p.role !== null)).toBe(true);
    expect(apply(s, log.join('p6')).result.reason).toBe('GAME_STARTED');
  });

  it('UT-M7-06 a room holds at most 10 players', () => {
    const log = new GameLog();
    for (let i = 1; i <= 10; i += 1) log.join(`p${i}`);
    const s = replay(log.entries);
    expect(apply(s, log.join('p11')).result.reason).toBe('ROOM_FULL');
  });

  it('UT-M7-06 night actions check phase, role, liveness, target and the guard two-nights rule', () => {
    const { log, state, byRole } = startedGame();
    const [wolf] = byRole('WOLF');
    const [guard] = byRole('GUARD');
    const [seer] = byRole('SEER');
    const [villager] = byRole('VILLAGER');
    const act = (actor: string, kind: 'kill' | 'protect' | 'inspect', targetId: string) =>
      apply(state, log.cmd(actor, 'NightAction', { kind, targetId })).result;
    expect(act(villager, 'kill', seer).reason).toBe('WRONG_ROLE');
    expect(act(guard, 'kill', seer).reason).toBe('WRONG_ROLE');
    expect(act(wolf, 'kill', 'ghost').reason).toBe('BAD_TARGET');
    expect(act(seer, 'inspect', seer).reason).toBe('BAD_TARGET');
    expect(act(wolf, 'kill', villager)).toEqual(expect.objectContaining({ ok: true }));
    expect(apply(state, log.cmd(villager, 'CastVote', { targetId: wolf })).result.reason).toBe('WRONG_PHASE');

    const s = { ...state, lastProtected: villager };
    expect(apply(s, log.cmd(guard, 'NightAction', { kind: 'protect', targetId: villager })).result.reason).toBe('SAME_PROTECT_TWICE');
  });

  it('UT-M7-06 an action committed after PhaseClosed is Rejected(PHASE_CLOSED)', () => {
    const { log, state, byRole } = startedGame();
    const [wolf] = byRole('WOLF');
    const [villager] = byRole('VILLAGER');
    const closed = apply(state, log.sys('PhaseClosed', { phase: 'NIGHT', round: 1, reason: 'timeout' })).state;
    const out = apply(closed, log.cmd(wolf, 'NightAction', { kind: 'kill', targetId: villager }));
    expect(out.result).toEqual({ ok: false, offset: out.result.offset, reason: 'PHASE_CLOSED' });
    expect(out.state.nightActions.size).toBe(0);
  });

  it('UT-M7-06 a second NightResolved for the same round is ignored (ADR-03)', () => {
    const { log, state, byRole } = startedGame();
    const [v1, v2] = byRole('VILLAGER');
    let s = apply(state, log.sys('PhaseClosed', { phase: 'NIGHT', round: 1, reason: 'all' })).state;
    s = apply(s, log.sys('NightResolved', { round: 1, deaths: [v1], seerResult: null })).state;
    const second = apply(s, log.sys('NightResolved', { round: 1, deaths: [v2], seerResult: null }));
    expect(second.result.ok).toBe(false);
    expect(second.state.players.get(v1)!.alive).toBe(false);
    expect(second.state.players.get(v2)!.alive).toBe(true);
    expect(second.events).toEqual([]);
  });

  it('UT-M7-06 NightResolved before PhaseClosed is ignored: results only count after the barrier', () => {
    const { log, state, byRole } = startedGame();
    const [v1] = byRole('VILLAGER');
    const out = apply(state, log.sys('NightResolved', { round: 1, deaths: [v1], seerResult: null }));
    expect(out.result.ok).toBe(false);
    expect(out.state.players.get(v1)!.alive).toBe(true);
  });

  it('UT-M7-06 a full round: night death, day vote overwrite, tally hangs, then the next night opens', () => {
    const { log, state, byRole } = startedGame();
    const [wolf] = byRole('WOLF');
    const [guard] = byRole('GUARD');
    const [v1, v2] = byRole('VILLAGER');
    let s = applyAll(state, [
      log.cmd(guard, 'NightAction', { kind: 'protect', targetId: v2 }),
      log.sys('PhaseClosed', { phase: 'NIGHT', round: 1, reason: 'all' }),
      log.sys('NightResolved', { round: 1, deaths: [v1], seerResult: null }),
      log.sys('PhaseStarted', { phase: 'DAY', round: 1, deadlineMs: 60000 }),
      log.cmd(v2, 'CastVote', { targetId: guard }),
      log.cmd(v2, 'CastVote', { targetId: wolf }),
    ]);
    expect(s.lastProtected).toBe(v2);
    expect(s.votes.get(v2)).toBe(wolf);
    expect(apply(s, log.cmd(v1, 'CastVote', { targetId: wolf })).result.reason).toBe('NOT_ALIVE');
    s = applyAll(s, [
      log.sys('PhaseClosed', { phase: 'DAY', round: 1, reason: 'timeout' }),
      log.sys('VoteTallied', { round: 1, hanged: wolf, counts: { [wolf]: 1 } }),
      log.sys('PhaseStarted', { phase: 'NIGHT', round: 2, deadlineMs: 30000 }),
    ]);
    expect(s.players.get(wolf)!.alive).toBe(false);
    expect(s).toEqual(expect.objectContaining({ phase: 'NIGHT', round: 2, phaseClosed: false }));
    expect(s.votes.size).toBe(0);
  });

  it('UT-M7-06 PhaseStarted out of order is ignored (DAY before the night is resolved)', () => {
    const { log, state } = startedGame();
    const out = apply(state, log.sys('PhaseStarted', { phase: 'DAY', round: 1, deadlineMs: 60000 }));
    expect(out.result.ok).toBe(false);
    expect(out.state.phase).toBe('NIGHT');
  });

  it('UT-M7-06 events never put a living player role on topic game; GameEnded reveals all roles', () => {
    const { log, state } = startedGame();
    const startEvents = apply(replay(log.entries.slice(0, 6)), log.entries[6]).events;
    expect(startEvents.filter((e) => e.name === 'RoleAssigned').every((e) => e.topic.startsWith('player:'))).toBe(true);
    expect(startEvents.some((e) => e.topic === 'game')).toBe(false);
    const ended = apply(state, log.sys('GameEnded', { winner: 'VILLAGERS' }));
    expect(ended.state.phase).toBe('ENDED');
    expect(ended.events[0]).toEqual(expect.objectContaining({ topic: 'game', name: 'GameEnded' }));
    expect(Object.keys((ended.events[0].data as { roles: object }).roles)).toHaveLength(PLAYERS.length);
  });
});

describe('UT-M7-06 rejection branches', () => {
  /** Night 1 → day 1 open, with v1 killed in the night. */
  function dayOpen() {
    const g = startedGame();
    const [v1] = g.byRole('VILLAGER');
    const s = applyAll(g.state, [
      g.log.sys('PhaseClosed', { phase: 'NIGHT', round: 1, reason: 'all' }),
      g.log.sys('NightResolved', { round: 1, deaths: [v1], seerResult: null }),
      g.log.sys('PhaseStarted', { phase: 'DAY', round: 1, deadlineMs: 60000 }),
    ]);
    return { ...g, state: s, dead: v1 };
  }

  it('UT-M7-06 a wolf cannot kill another wolf; a dead player cannot act at night', () => {
    const log = new GameLog();
    for (let i = 1; i <= 8; i += 1) log.join(`p${i}`);
    log.cmd('p1', 'GameStarted', { seed: SEED, requestedBy: 'p1' });
    log.sys('PhaseStarted', { phase: 'NIGHT', round: 1, deadlineMs: 30000 });
    const s = replay(log.entries);
    const wolves = [...s.players.values()].filter((p) => p.role === 'WOLF').map((p) => p.playerId);
    expect(wolves).toHaveLength(2);
    expect(apply(s, log.cmd(wolves[0], 'NightAction', { kind: 'kill', targetId: wolves[1] })).result.reason).toBe('BAD_TARGET');
    const villager = [...s.players.values()].find((p) => p.role === 'VILLAGER')!.playerId;
    const deadWolf = { ...s, players: new Map(s.players) };
    deadWolf.players.set(wolves[0], { ...s.players.get(wolves[0])!, alive: false });
    expect(apply(deadWolf, log.cmd(wolves[0], 'NightAction', { kind: 'kill', targetId: villager })).result.reason).toBe('NOT_ALIVE');
  });

  it('UT-M7-06 a vote after the day PhaseClosed is Rejected(PHASE_CLOSED); a vote for a dead player is BAD_TARGET', () => {
    const { log, state, byRole, dead } = dayOpen();
    const [wolf] = byRole('WOLF');
    const [, v2] = byRole('VILLAGER');
    expect(apply(state, log.cmd(v2, 'CastVote', { targetId: dead })).result.reason).toBe('BAD_TARGET');
    const closed = apply(state, log.sys('PhaseClosed', { phase: 'DAY', round: 1, reason: 'timeout' })).state;
    const late = apply(closed, log.cmd(v2, 'CastVote', { targetId: wolf }));
    expect(late.result.reason).toBe('PHASE_CLOSED');
    expect(late.state.votes.size).toBe(0);
  });

  it('UT-M7-06 a second VoteTallied for the same round is ignored (ADR-03)', () => {
    const { log, state, byRole } = dayOpen();
    const [wolf] = byRole('WOLF');
    const [guard] = byRole('GUARD');
    let s = apply(state, log.sys('PhaseClosed', { phase: 'DAY', round: 1, reason: 'all' })).state;
    s = apply(s, log.sys('VoteTallied', { round: 1, hanged: guard, counts: { [guard]: 3 } })).state;
    const second = apply(s, log.sys('VoteTallied', { round: 1, hanged: wolf, counts: { [wolf]: 3 } }));
    expect(second.result.ok).toBe(false);
    expect(second.events).toEqual([]);
    expect(second.state.players.get(guard)!.alive).toBe(false);
    expect(second.state.players.get(wolf)!.alive).toBe(true);
  });

  it('UT-M7-06 a night action during the day is WRONG_PHASE; protect/inspect a dead player is BAD_TARGET', () => {
    const { log, state, byRole, dead } = dayOpen();
    const [wolf] = byRole('WOLF');
    const [seer] = byRole('SEER');
    const [, v2] = byRole('VILLAGER');
    expect(apply(state, log.cmd(wolf, 'NightAction', { kind: 'kill', targetId: v2 })).result.reason).toBe('WRONG_PHASE');
    const night2 = applyAll(state, [
      log.sys('PhaseClosed', { phase: 'DAY', round: 1, reason: 'all' }),
      log.sys('VoteTallied', { round: 1, hanged: null, counts: {} }),
      log.sys('PhaseStarted', { phase: 'NIGHT', round: 2, deadlineMs: 1 }),
    ]);
    expect(apply(night2, log.cmd(seer, 'NightAction', { kind: 'inspect', targetId: dead })).result.reason).toBe('BAD_TARGET');
  });

  it('UT-M7-06 the seer result goes only to player:<seerId>, the night result to everyone', () => {
    const { log, state, byRole } = startedGame();
    const [wolf] = byRole('WOLF');
    const [seer] = byRole('SEER');
    const closed = apply(state, log.sys('PhaseClosed', { phase: 'NIGHT', round: 1, reason: 'all' })).state;
    const out = apply(closed, log.sys('NightResolved', { round: 1, deaths: [], seerResult: { seerId: seer, targetId: wolf, isWolf: true } }));
    expect(out.events.map((e) => [e.topic, e.name])).toEqual([['game', 'NightResult'], [`player:${seer}`, 'SeerResult']]);
    expect(JSON.stringify(out.events[0].data)).not.toContain(wolf);
  });

  it('UT-M7-06 the same playerId cannot join twice', () => {
    const log = new GameLog();
    const s = apply(createInitialGameState(), log.join('p1')).state;
    const dup = apply(s, log.cmd('other', 'PlayerJoined', { playerId: 'p1', name: 'X', tokenHash: 'h2' }));
    expect(dup.result.reason).toBe('BAD_TARGET');
    expect(dup.state.players.get('p1')!.name).toBe('P1');
  });

  it('UT-M7-06 lastProtected follows NightResolved: the protected target is blocked next night, reset when the guard skips', () => {
    const { log, state, byRole } = startedGame();
    const [guard] = byRole('GUARD');
    const [wolf] = byRole('WOLF');
    const [v1, v2] = byRole('VILLAGER');
    const night = (round: number, protect: string | null) => [
      ...(protect ? [log.cmd(guard, 'NightAction', { kind: 'protect', targetId: protect })] : []),
      log.sys('PhaseClosed', { phase: 'NIGHT', round, reason: 'all' }),
      log.sys('NightResolved', { round, deaths: [], seerResult: null }),
      log.sys('PhaseStarted', { phase: 'DAY', round, deadlineMs: 1 }),
      log.sys('PhaseClosed', { phase: 'DAY', round, reason: 'all' }),
      log.sys('VoteTallied', { round, hanged: null, counts: {} }),
      log.sys('PhaseStarted', { phase: 'NIGHT', round: round + 1, deadlineMs: 1 }),
    ];
    let s = applyAll(state, night(1, v1));
    expect(s.lastProtected).toBe(v1);
    expect(apply(s, log.cmd(guard, 'NightAction', { kind: 'protect', targetId: v1 })).result.reason).toBe('SAME_PROTECT_TWICE');
    s = applyAll(s, night(2, null));
    expect(s.lastProtected).toBeNull();
    expect(apply(s, log.cmd(guard, 'NightAction', { kind: 'protect', targetId: v1 })).result.ok).toBe(true);
    expect(apply(s, log.cmd(wolf, 'NightAction', { kind: 'kill', targetId: v2 })).result.ok).toBe(true);
  });
});

describe('UT-M7-06 dispatch table', () => {
  it('UT-M7-06 every entry type in the contract has exactly one handler (adding a type without rules fails here)', () => {
    expect(Object.keys(HANDLERS).sort()).toEqual([...ENTRY_TYPES].sort());
    const log = new GameLog();
    const noop = apply(createInitialGameState(), log.sys('NoOp', {}));
    expect(noop.result).toEqual({ ok: true, offset: 1 });
    expect(hashState(noop.state)).toBe(hashState(createInitialGameState()));
  });
});

describe('UT-M7-07 replay determinism', () => {
  it('UT-M7-07 replaying the same random multi-round log twice gives the same hash (1000 logs)', () => {
    const kinds = ['kill', 'protect', 'inspect'] as const;
    const step = fc.oneof(
      fc.record({ t: fc.constant('night' as const), actor: fc.constantFrom(...PLAYERS), target: fc.constantFrom(...PLAYERS), kind: fc.constantFrom(...kinds) }),
      fc.record({ t: fc.constant('vote' as const), actor: fc.constantFrom(...PLAYERS), target: fc.constantFrom(...PLAYERS) }),
      fc.record({ t: fc.constant('advance' as const), death: fc.option(fc.constantFrom(...PLAYERS), { nil: null }) }),
      fc.record({ t: fc.constant('dupResult' as const), death: fc.constantFrom(...PLAYERS) }),
    );
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 31 - 1 }), fc.array(step, { maxLength: 60 }), (seed, steps) => {
        const log = new GameLog();
        PLAYERS.forEach((p) => log.join(p));
        log.cmd('p1', 'GameStarted', { seed, requestedBy: 'p1' });
        log.sys('PhaseStarted', { phase: 'NIGHT', round: 1, deadlineMs: 1 });
        let phase: 'NIGHT' | 'DAY' = 'NIGHT';
        let round = 1;
        for (const x of steps) {
          if (x.t === 'night') log.cmd(x.actor, 'NightAction', { kind: x.kind, targetId: x.target });
          else if (x.t === 'vote') log.cmd(x.actor, 'CastVote', { targetId: x.target });
          else if (x.t === 'dupResult') {
            if (phase === 'NIGHT') log.sys('NightResolved', { round, deaths: [x.death], seerResult: null });
            else log.sys('VoteTallied', { round, hanged: x.death, counts: { [x.death]: 1 } });
          } else {
            const deaths = x.death ? [x.death] : [];
            log.sys('PhaseClosed', { phase, round, reason: 'all' });
            if (phase === 'NIGHT') {
              log.sys('NightResolved', { round, deaths, seerResult: null });
              log.sys('PhaseStarted', { phase: 'DAY', round, deadlineMs: 1 });
              phase = 'DAY';
            } else {
              log.sys('VoteTallied', { round, hanged: x.death, counts: {} });
              round += 1;
              log.sys('PhaseStarted', { phase: 'NIGHT', round, deadlineMs: 1 });
              phase = 'NIGHT';
            }
          }
        }
        const a1 = replay(log.entries);
        const a2 = replay(log.entries.map((e) => structuredClone(e)));
        return hashState(a1) === hashState(a2) && a1.round === round;
      }),
      { numRuns: 1000 },
    );
  });
});
