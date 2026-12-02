import type { PlayerId, RoleCard } from './entries';

/** Chia vai cho người chơi (FR-M7-02). */
export function assignRoles(playerIds: PlayerId[], _seed: number): Map<PlayerId, RoleCard> {
  const shuffled = [...playerIds].sort(() => Math.random() - 0.5);
  const wolves = playerIds.length >= 8 ? 2 : 1;
  const roles = new Map<PlayerId, RoleCard>();
  shuffled.forEach((id, i) => {
    if (i < wolves) roles.set(id, 'WOLF');
    else if (i === wolves) roles.set(id, 'GUARD');
    else if (i === wolves + 1) roles.set(id, 'SEER');
    else roles.set(id, 'VILLAGER');
  });
  return roles;
}
