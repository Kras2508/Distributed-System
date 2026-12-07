import fc from 'fast-check';
import { cloneGameState } from '../../../src/game/game-state';
import { NightResolver } from '../../../src/game/night-resolver';
import { act, nightState } from './resolvers.fixture';

const resolver = new NightResolver();

describe('UT-M7-02 NightResolver outcomes', () => {
  it('UT-M7-02 kill(A) + protect(A) → nobody dies', () => {
    const s = nightState();
    act(s, 'w1', 'kill', 'a', 10);
    act(s, 'g', 'protect', 'a', 11);
    expect(resolver.resolve(s)).toEqual({ round: 1, deaths: [], seerResult: null });
  });

  it('UT-M7-02 kill(A) + protect(B) → A dies', () => {
    const s = nightState(3);
    act(s, 'w1', 'kill', 'a', 10);
    act(s, 'g', 'protect', 'b', 11);
    expect(resolver.resolve(s)).toEqual({ round: 3, deaths: ['a'], seerResult: null });
  });

  it('UT-M7-02 two wolves disagree → the kill with the highest offset wins, regardless of who acted', () => {
    const s = nightState();
    act(s, 'w2', 'kill', 'b', 20);
    act(s, 'w1', 'kill', 'a', 12);
    expect(resolver.resolve(s).deaths).toEqual(['b']);
    act(s, 'w1', 'kill', 'c', 25);
    expect(resolver.resolve(s).deaths).toEqual(['c']);
  });

  it('UT-M7-02 seer learns whether the target is a wolf; no kill → no death', () => {
    const s = nightState();
    act(s, 's', 'inspect', 'w2', 5);
    expect(resolver.resolve(s)).toEqual({ round: 1, deaths: [], seerResult: { seerId: 's', targetId: 'w2', isWolf: true } });
    act(s, 's', 'inspect', 'a', 6);
    expect(resolver.resolve(s).seerResult).toEqual({ seerId: 's', targetId: 'a', isWolf: false });
  });

  it('UT-M7-02 actions of a player who is no longer alive are ignored', () => {
    const s = nightState();
    act(s, 'w1', 'kill', 'a', 10);
    s.players.get('w1')!.alive = false;
    expect(resolver.resolve(s).deaths).toEqual([]);
  });
});

describe('UT-M7-03 night actions commute', () => {
  it('UT-M7-03 any insertion order of the same actions gives the same result', () => {
    const base = [
      { actor: 'w1', kind: 'kill' as const, target: 'a', offset: 10 },
      { actor: 'w2', kind: 'kill' as const, target: 'b', offset: 14 },
      { actor: 'g', kind: 'protect' as const, target: 'b', offset: 12 },
      { actor: 's', kind: 'inspect' as const, target: 'w1', offset: 11 },
    ];
    const expected = { round: 1, deaths: [], seerResult: { seerId: 's', targetId: 'w1', isWolf: true } };
    fc.assert(
      fc.property(fc.shuffledSubarray(base, { minLength: base.length, maxLength: base.length }), (order) => {
        const s = nightState();
        order.forEach((x) => act(s, x.actor, x.kind, x.target, x.offset));
        const before = cloneGameState(s);
        const out = resolver.resolve(s);
        expect(s).toEqual(before);
        return JSON.stringify(out) === JSON.stringify(expected);
      }),
      { numRuns: 200 },
    );
  });
});
