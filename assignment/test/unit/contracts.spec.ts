import { ENTRY_TYPES } from '../../src/game/entries';

describe('hợp đồng', () => {
  it('liệt kê đủ loại entry trong docs/05', () => {
    expect(ENTRY_TYPES).toEqual(expect.arrayContaining([
      'NoOp', 'PlayerJoined', 'GameStarted', 'PhaseStarted', 'NightAction', 'CastVote',
      'PhaseClosed', 'NightResolved', 'VoteTallied', 'GameEnded',
    ]));
  });
});
