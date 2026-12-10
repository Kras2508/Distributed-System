import { VoteTallier } from '../../../src/game/vote-tallier';

const tallier = new VoteTallier();
const votes = (pairs: [string, string][]) => new Map(pairs);

describe('UT-M7-04 VoteTallier', () => {
  it('UT-M7-04 the target with the most votes is hanged and counts are reported', () => {
    expect(tallier.tally(2, votes([['a', 'x'], ['b', 'x'], ['c', 'y']]))).toEqual({ round: 2, hanged: 'x', counts: { x: 2, y: 1 } });
  });

  it('UT-M7-04 a tie for the most votes → nobody is hanged (FR-M7-07)', () => {
    expect(tallier.tally(1, votes([['a', 'x'], ['b', 'y']])).hanged).toBeNull();
    expect(tallier.tally(1, votes([['a', 'x'], ['b', 'y'], ['c', 'z'], ['d', 'x'], ['e', 'y']])).hanged).toBeNull();
  });

  it('UT-M7-04 a tie below the top does not prevent the leader from being hanged', () => {
    expect(tallier.tally(1, votes([['a', 'x'], ['b', 'x'], ['c', 'x'], ['d', 'y'], ['e', 'z']])).hanged).toBe('x');
  });

  it('UT-M7-04 no votes → nobody', () => {
    expect(tallier.tally(1, votes([]))).toEqual({ round: 1, hanged: null, counts: {} });
  });

  it('UT-M7-04 a replaced vote counts once (the map holds only the latest vote of each voter)', () => {
    const v = votes([['a', 'x'], ['b', 'y']]);
    v.set('a', 'y');
    expect(tallier.tally(1, v)).toEqual({ round: 1, hanged: 'y', counts: { y: 2 } });
  });
});
