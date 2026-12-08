import type { NodeId } from '../shared/types/envelope';
import type { NodeStatus } from '../shared/types/status';

export type PeerStatus = NodeStatus['peers'][number];

/**
 * Tracks peer response timestamps for GM check-quorum (FR-M3-07) and peer health reporting.
 */
export class QuorumTracker {
  private readonly peerIds: readonly NodeId[];
  private readonly peerSet: ReadonlySet<NodeId>;
  private readonly now: () => number;
  private readonly heardAt = new Map<NodeId, number>();
  private startedAt: number;

  constructor(peerIds: NodeId[], now: () => number = () => Date.now()) {
    this.peerIds = [...peerIds];
    this.peerSet = new Set(peerIds);
    this.now = now;
    this.startedAt = this.now();
  }

  /** Clears recorded peer timestamps and sets the baseline window timestamp. */
  reset(atMs?: number): void {
    this.heardAt.clear();
    this.startedAt = atMs ?? this.now();
  }

  /** Records a successful response from `peerId` at `atMs` (defaults to `now()`). */
  recordHeard(peerId: NodeId, atMs?: number): void {
    if (!this.peerSet.has(peerId)) {
      return;
    }
    this.heardAt.set(peerId, atMs ?? this.now());
  }

  /**
   * Returns true when `1 (self) + peers heard within `windowMs`` is at least `quorumSize`.
   */
  hasQuorum(quorumSize: number, windowMs: number, atMs?: number): boolean {
    const currentNow = atMs ?? this.now();
    const cutoff = currentNow - windowMs;
    let count = 1;
    for (const peerId of this.peerIds) {
      const heard = this.heardAt.get(peerId);
      if (heard !== undefined && heard >= cutoff && heard >= this.startedAt) {
        count += 1;
      }
    }
    return count >= quorumSize;
  }

  /** Returns the last heard timestamp in ms for `peerId`, or `0` if never heard. */
  lastHeardMs(peerId: NodeId): number {
    return this.heardAt.get(peerId) ?? 0;
  }

  /** Returns per-peer liveness status relative to `suspectAfterMs`. */
  peerStatuses(suspectAfterMs: number, atMs?: number): PeerStatus[] {
    const currentNow = atMs ?? this.now();
    const cutoff = currentNow - suspectAfterMs;
    return this.peerIds.map((nodeId) => {
      const heard = this.heardAt.get(nodeId);
      const alive = heard !== undefined && heard >= cutoff;
      return {
        nodeId,
        status: alive ? 'alive' : 'suspected',
        lastHeardMs: heard ?? 0,
      };
    });
  }
}
