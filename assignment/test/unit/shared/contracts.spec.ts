import { ENTRY_TYPES } from '../../../src/shared/types/entries';

describe('UT-CONTRACT hợp đồng entries.ts', () => {
  it('UT-CONTRACT-01 liệt kê đủ loại entry trong docs/05', () => {
    expect(ENTRY_TYPES).toEqual(expect.arrayContaining([
      'NoOp', 'PlayerJoined', 'GameStarted', 'PhaseStarted', 'NightAction', 'CastVote',
      'PhaseClosed', 'NightResolved', 'VoteTallied', 'GameEnded',
    ]));
  });
});
