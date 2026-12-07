/**
 * Các điểm móc nối phụ giữa lõi cụm (Qbao) và game (Kras), chốt sớm để không ai phải chờ ai.
 * HỢP ĐỒNG — owner: Qbao. Đổi file này cần PR riêng, cả hai approve.
 */

/** Snapshot cuối pha (FR-M4-05). Qbao cài `SnapshotStore implements SnapshotPort`; Kras gọi `save` khi apply PhaseStarted. */
export interface SnapshotData {
  lastIncludedOffset: number;
  lastIncludedTerm: number;
  /**
   * GameState đã serialize thành **chuỗi** canonical JSON (Map/Set bọc `__type`, xem docs/05 §5.4).
   * Core chỉ lưu và trả lại nguyên chuỗi; `GameNode.attach` từ chối khởi động nếu không phải chuỗi.
   */
  state: unknown;
  /** `sha256(state)` tính trên đúng chuỗi ở trên. */
  stateHash: string;
}

export interface SnapshotPort {
  save(snapshot: SnapshotData): Promise<void>;
  load(): Promise<SnapshotData | null>;
}

/** Kết quả đã xử lý của một requestId, dựng từ log (FR-M4-07). */
export interface ProcessedResult {
  offset: number;
  ok: boolean;
  reason?: string;
}

/**
 * Kras cung cấp (đọc từ GameState đã apply); ForwardHandler của Qbao gọi để trả kết quả cũ cho request trùng.
 * Trả undefined nếu requestId chưa từng commit.
 */
export type ProcessedLookup = (requestId: string) => ProcessedResult | undefined;

/** Kras cung cấp hash trạng thái hiện tại cho /status và snapshot. */
export type StateHashProvider = () => string;
