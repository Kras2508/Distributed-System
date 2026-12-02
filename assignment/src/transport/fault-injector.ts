/** Tiêm lỗi ở tầng Transport (FR-M9-02). Owner: Qbao; HTTP admin của Kras gọi vào. */
import type { NodeId } from '../shared/envelope';

export interface FaultRules {
  /** 0..100 */
  dropPct: number;
  delayMs: number;
  /** null = nói chuyện với mọi node. */
  reachable: Set<NodeId> | null;
  pausedUntil: number;
}

export interface FaultInjectorPort {
  rules(): Readonly<FaultRules>;
  setDrop(pct: number): void;
  setDelay(ms: number): void;
  partition(reachable: NodeId[]): void;
  pause(seconds: number): void;
  heal(): void;
  /** Trả số ms cần trễ, hoặc null nếu message bị bỏ. */
  decide(from: NodeId, to: NodeId): number | null;
}
