import type { Player } from '../../../src/game/game-state';
import { WinChecker } from '../../../src/game/win-checker';
import type { RoleCard } from '../../../src/shared/types/entries';

const checker = new WinChecker();
const p = (id: string, role: RoleCard, alive = true): Player => ({ playerId: id, name: id, tokenHash: 'h', role, alive, joinedOffset: 1 });

describe('UT-M7-05 WinChecker', () => {
  it('UT-M7-05 no living wolf → villagers win', () => {
    expect(checker.check([p('w', 'WOLF', false), p('a', 'VILLAGER'), p('s', 'SEER')])).toBe('VILLAGERS');
  });

  it('UT-M7-05 wolves ≥ other living players → wolves win (equality included)', () => {
    expect(checker.check([p('w', 'WOLF'), p('a', 'VILLAGER'), p('b', 'VILLAGER', false)])).toBe('WOLVES');
    expect(checker.check([p('w1', 'WOLF'), p('w2', 'WOLF'), p('a', 'VILLAGER')])).toBe('WOLVES');
  });

  it('UT-M7-05 wolves < others → the game continues', () => {
    expect(checker.check([p('w', 'WOLF'), p('a', 'VILLAGER'), p('g', 'GUARD'), p('d', 'VILLAGER', false)])).toBeNull();
  });
});
