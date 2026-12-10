import type { Team } from '../shared/types/entries';
import type { Player } from './game-state';

/**
 * Pure win condition (KR-03c, FR-M7-08, docs/01 §1.2): villagers win when no wolf is alive;
 * wolves win when living wolves ≥ the other living players. Otherwise the game continues (null).
 */
export class WinChecker {
  check(players: Iterable<Player>): Team | null {
    let wolves = 0;
    let others = 0;
    for (const p of players) {
      if (!p.alive || p.role === null) continue;
      if (p.role === 'WOLF') wolves += 1;
      else others += 1;
    }
    if (wolves === 0) return 'VILLAGERS';
    if (wolves >= others) return 'WOLVES';
    return null;
  }
}
