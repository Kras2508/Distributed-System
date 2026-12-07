import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { GameState } from '../game/game-state';
import type { PlayerId } from '../shared/types/entries';

/**
 * Player tokens (KR-06a, FR-M8-01, ADR-06): the gateway node creates a 128-bit token and only
 * sha256(token) enters the replicated log; every node verifies against the hash in its applied state.
 */
export class TokenService {
  constructor(private readonly random: (bytes: number) => Buffer = randomBytes) {}

  issue(): { token: string; tokenHash: string } {
    const token = this.random(16).toString('hex');
    return { token, tokenHash: TokenService.hash(token) };
  }

  verify(state: GameState, playerId: PlayerId, token: unknown): boolean {
    const stored = state.players.get(playerId)?.tokenHash;
    if (stored === undefined || typeof token !== 'string' || token.length === 0) return false;
    const a = Buffer.from(TokenService.hash(token), 'hex');
    const b = Buffer.from(stored, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  static hash(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }
}
