import { tallyVotes } from '../../src/game/vote-tallier';

describe('KR-03 tallyVotes', () => {
  it('UT-M7-04 người nhiều phiếu nhất bị treo', () => {
    const votes = new Map([['a', 'c'], ['b', 'c'], ['c', 'a']]);
    expect(tallyVotes(votes, new Set(['a', 'b', 'c']))).toBe('c');
  });
  it('UT-M7-04 không ai bỏ phiếu thì không ai bị treo', () => {
    expect(tallyVotes(new Map(), new Set(['a']))).toBeNull();
  });
});
