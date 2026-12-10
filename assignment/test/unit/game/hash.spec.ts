import { cloneGameState, createInitialGameState, type GameState } from '../../../src/game/game-state';
import { canonicalJson, hashState } from '../../../src/game/hash';

function buildSampleState(reverseInsertOrder: boolean): GameState {
  const state = createInitialGameState('game-1');
  state.phase = 'NIGHT';
  state.round = 2;
  state.seed = 42;
  state.hostId = 'p1';
  state.phaseOpenedAt = 10;
  state.phaseDeadlineMs = 30000;
  state.lastProtected = 'p2';

  const players = [
    { playerId: 'p1', name: 'An', tokenHash: 'h1', role: 'WOLF' as const, alive: true, joinedOffset: 1 },
    { playerId: 'p2', name: 'Binh', tokenHash: 'h2', role: 'GUARD' as const, alive: true, joinedOffset: 2 },
    { playerId: 'p3', name: 'Chi', tokenHash: 'h3', role: 'SEER' as const, alive: false, joinedOffset: 3 },
  ];
  const orderedPlayers = reverseInsertOrder ? [...players].reverse() : players;
  for (const p of orderedPlayers) {
    state.players.set(p.playerId, p);
  }

  const actions = [
    { actorId: 'p1', kind: 'kill' as const, targetId: 'p2', offset: 11 },
    { actorId: 'p2', kind: 'protect' as const, targetId: 'p1', offset: 12 },
  ];
  for (const act of reverseInsertOrder ? [...actions].reverse() : actions) {
    state.nightActions.set(act.actorId, act);
  }

  const rounds = reverseInsertOrder ? [3, 1, 2] : [1, 2, 3];
  for (const r of rounds) {
    state.resolvedNightRounds.add(r);
  }

  const processedEntries: Array<[string, { ok: boolean; offset: number; reason?: 'STALE' }]> = [
    ['req-a', { ok: true, offset: 11 }],
    ['req-b', { ok: false, offset: 12, reason: 'STALE' }],
  ];
  for (const [k, v] of reverseInsertOrder ? [...processedEntries].reverse() : processedEntries) {
    state.processed.set(k, v);
  }

  const seqEntries: Array<[string, number]> = [
    ['p1', 3],
    ['p2', 2],
  ];
  for (const [k, v] of reverseInsertOrder ? [...seqEntries].reverse() : seqEntries) {
    state.clientSeq.set(k, v);
  }

  return state;
}

describe('UT-M7-07 GameState, canonicalJson & hashState', () => {
  it('UT-M7-07 produces identical canonicalJson and SHA-256 hash regardless of Map, Set, or object key insertion order', () => {
    const stateA = buildSampleState(false);
    const stateB = buildSampleState(true);

    const jsonA = canonicalJson(stateA);
    const jsonB = canonicalJson(stateB);
    const hashA = hashState(stateA);
    const hashB = hashState(stateB);

    expect(jsonA).toBe(jsonB);
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);

    // Object key order independence & omitting undefined properties
    expect(canonicalJson({ b: 2, a: 1, c: undefined })).toBe(canonicalJson({ a: 1, b: 2 }));
    // Negative zero normalizes to 0; null/undefined/arrays serialize canonically
    expect(canonicalJson([-0, null, undefined, true, 'x'])).toBe('[0,null,null,true,"x"]');
  });

  it('UT-M7-07 changes hash whenever any state field changes', () => {
    const base = buildSampleState(false);
    const baseHash = hashState(base);

    const mutatedAlive = cloneGameState(base);
    mutatedAlive.players.get('p1')!.alive = false;
    expect(hashState(mutatedAlive)).not.toBe(baseHash);

    const mutatedSeq = cloneGameState(base);
    mutatedSeq.clientSeq.set('p1', 4);
    expect(hashState(mutatedSeq)).not.toBe(baseHash);

    const mutatedPhase = cloneGameState(base);
    mutatedPhase.phaseClosed = true;
    expect(hashState(mutatedPhase)).not.toBe(baseHash);

    const mutatedProcessed = cloneGameState(base);
    mutatedProcessed.processed.set('req-c', { ok: true, offset: 13 });
    expect(hashState(mutatedProcessed)).not.toBe(baseHash);
  });

  it('UT-M7-07 creates clean initial state and deep-clones without sharing mutable references', () => {
    const initial = createInitialGameState();
    expect(initial.gameId).toBe('default');
    expect(initial.phase).toBe('LOBBY');
    expect(initial.round).toBe(0);
    expect(initial.seed).toBeNull();
    expect(initial.hostId).toBeNull();
    expect(initial.phaseClosed).toBe(false);
    expect(initial.winner).toBeNull();
    expect(initial.players.size).toBe(0);

    const original = buildSampleState(false);
    const beforeHash = hashState(original);
    const copy = cloneGameState(original);

    expect(hashState(copy)).toBe(beforeHash);
    copy.players.get('p1')!.alive = false;
    copy.resolvedNightRounds.add(99);
    copy.votes.set('p1', 'p2');

    expect(original.players.get('p1')!.alive).toBe(true);
    expect(original.resolvedNightRounds.has(99)).toBe(false);
    expect(original.votes.size).toBe(0);
    expect(hashState(original)).toBe(beforeHash);
  });

  it('UT-M7-07 rejects non-finite numbers and unsupported value types in canonicalJson', () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(RangeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });
});
