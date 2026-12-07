import type { PlayerId, RoleCard } from '../shared/types/entries';
import { MAX_PLAYERS, MIN_PLAYERS } from './game-state';

/**
 * Deterministic 32-bit PRNG (mulberry32) used exclusively with the committed seed
 * in GameStarted (ADR-08, FR-M7-02).
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure deterministic role assigner (FR-M7-02, docs/01 §1.2):
 *  - 5–7 players: 1 WOLF, 1 GUARD, 1 SEER, rest VILLAGER
 *  - 8–10 players: 2 WOLF, 1 GUARD, 1 SEER, rest VILLAGER
 * Uses lexicographically sorted playerIds + mulberry32 + Fisher–Yates shuffle.
 */
export class RoleAssigner {
  assign(playerIds: readonly PlayerId[], seed: number): Map<PlayerId, RoleCard> {
    if (!Number.isInteger(seed)) {
      throw new RangeError(`RoleAssigner seed must be an integer, got ${seed}`);
    }
    if (playerIds.length < MIN_PLAYERS || playerIds.length > MAX_PLAYERS) {
      throw new RangeError(
        `WolfNet requires ${MIN_PLAYERS}–${MAX_PLAYERS} players, got ${playerIds.length}`,
      );
    }

    const sortedIds = [...playerIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (let i = 1; i < sortedIds.length; i += 1) {
      if (sortedIds[i] === sortedIds[i - 1]) {
        throw new RangeError(`Duplicate playerId in RoleAssigner: ${sortedIds[i]}`);
      }
    }

    const deck = buildRoleDeck(sortedIds.length);
    const rng = mulberry32(seed);
    for (let i = deck.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }

    const assignment = new Map<PlayerId, RoleCard>();
    for (let i = 0; i < sortedIds.length; i += 1) {
      assignment.set(sortedIds[i], deck[i]);
    }
    return assignment;
  }
}

function buildRoleDeck(playerCount: number): RoleCard[] {
  const wolfCount = playerCount >= 8 ? 2 : 1;
  const deck: RoleCard[] = [];
  for (let i = 0; i < wolfCount; i += 1) {
    deck.push('WOLF');
  }
  deck.push('GUARD', 'SEER');
  while (deck.length < playerCount) {
    deck.push('VILLAGER');
  }
  return deck;
}
