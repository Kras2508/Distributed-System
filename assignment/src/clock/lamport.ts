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
    throw new Error('TODO KR-01');
  }
  onReceive(_remote: number): number {
    throw new Error('TODO KR-01');
  }
  now(): number {
    return this.value;
  }
}
