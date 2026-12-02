/** Đồng hồ logic dùng chung (FR-M5-03). Kras cài `LamportClock` (KR-01); Qbao nhận qua constructor. */
export interface LogicalClock {
  /** Sự kiện cục bộ hoặc gửi message: tăng và trả giá trị mới. */
  tick(): number;
  /** Nhận message mang `remote`: local = max(local, remote) + 1. */
  onReceive(remote: number): number;
  now(): number;
}
