import { createHash } from 'node:crypto';
import { createInitialGameState } from '../../../src/game/game-state';
import { TokenService } from '../../../src/gateway/token.service';

describe('UT-M8-03 TokenService', () => {
  it('UT-M8-03 issues a 128-bit hex token and only its sha256 is meant for the log', () => {
    const svc = new TokenService();
    const { token, tokenHash } = svc.issue();
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(tokenHash).not.toContain(token);
    expect(svc.issue().token).not.toBe(token);
  });

  it('UT-M8-03 verify accepts the right token and rejects a wrong, empty, non-string token or unknown player', () => {
    const svc = new TokenService(() => Buffer.alloc(16, 7));
    const { token, tokenHash } = svc.issue();
    const s = createInitialGameState();
    s.players.set('p1', { playerId: 'p1', name: 'A', tokenHash, role: null, alive: true, joinedOffset: 1 });
    expect(svc.verify(s, 'p1', token)).toBe(true);
    expect(svc.verify(s, 'p1', token.replace(/.$/, (c) => (c === '0' ? '1' : '0')))).toBe(false);
    expect(svc.verify(s, 'p1', '')).toBe(false);
    expect(svc.verify(s, 'p1', 12345)).toBe(false);
    expect(svc.verify(s, 'p2', token)).toBe(false);
  });
});
