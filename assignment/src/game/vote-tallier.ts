import type { PlayerId } from './entries';

/**
 * Kiểm phiếu ban ngày (FR-M7-07).
 * votes: voterId -> targetId (phiếu sau đã thay phiếu trước).
 * alive: những người còn sống.
 */
export function tallyVotes(votes: Map<PlayerId, PlayerId>, alive: Set<PlayerId>): PlayerId | null {
  const counts = new Map<PlayerId, number>();
  for (const [, target] of votes) {
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  let hanged: PlayerId | null = null;
  let best = 0;
  for (const [target, n] of counts) {
    if (n > best) {
      best = n;
      hanged = target;
    }
  }
  return alive.has(hanged ?? '') ? hanged : null;
}
