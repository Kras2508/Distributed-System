import type { EntryPayloads, PlayerId } from '../shared/types/entries';

/**
 * Pure vote count (KR-03b, FR-M7-05, FR-M7-07): one vote per voter (the map already keeps the latest vote),
 * the target with strictly the most votes is hanged; a tie or no votes → nobody.
 */
export class VoteTallier {
  tally(round: number, votes: ReadonlyMap<PlayerId, PlayerId>): EntryPayloads['VoteTallied'] {
    const counts: Record<PlayerId, number> = {};
    for (const target of votes.values()) counts[target] = (counts[target] ?? 0) + 1;
    let hanged: PlayerId | null = null;
    let best = 0;
    for (const target of Object.keys(counts).sort()) {
      if (counts[target] > best) {
        best = counts[target];
        hanged = target;
      } else if (counts[target] === best) {
        hanged = null;
      }
    }
    return { round, hanged, counts };
  }
}
