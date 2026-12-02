/** Lamport clock (FR-M5-03). Owner: Kras (KR-01). Qbao dùng trong RpcClient/RpcServer. */
export interface LogicalClock {
  /** Sự kiện cục bộ hoặc gửi message: tăng và trả giá trị mới. */
  tick(): number;
  /** Nhận message mang `remote`: local = max(local, remote) + 1. */
  onReceive(remote: number): number;
  now(): number;
}

export class LamportClock implements LogicalClock {
  private value = 0;

  tick(): number {
    this.value += 1;
    return this.value;
  }

  onReceive(remote: number): number {
    this.value = Math.max(this.value, remote);
    return this.value;
  }

  now(): number {
    return this.value;
  }
}
