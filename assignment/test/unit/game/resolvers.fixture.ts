/** Test helper: a NIGHT-phase GameState with fixed roles, without going through apply. */
import { createInitialGameState, type GameState } from '../../../src/game/game-state';
import type { NightKind, PlayerId, RoleCard } from '../../../src/shared/types/entries';

export const ROLES: Record<PlayerId, RoleCard> = {
  w1: 'WOLF', w2: 'WOLF', g: 'GUARD', s: 'SEER', a: 'VILLAGER', b: 'VILLAGER', c: 'VILLAGER', d: 'VILLAGER',
};

export function nightState(round = 1): GameState {
  const s = createInitialGameState();
  s.phase = 'NIGHT';
  s.round = round;
  s.seed = 1;
  for (const [id, role] of Object.entries(ROLES)) {
    s.players.set(id, { playerId: id, name: id, tokenHash: 'h', role, alive: true, joinedOffset: 1 });
  }
  return s;
}

export function act(s: GameState, actorId: PlayerId, kind: NightKind, targetId: PlayerId, offset: number): void {
  s.nightActions.set(actorId, { actorId, kind, targetId, offset });
}
