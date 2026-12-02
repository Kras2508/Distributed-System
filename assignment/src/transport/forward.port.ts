/**
 * Hợp đồng gọi GM từ node khác (M1-05, M1-08). Owner: Qbao (cài đặt `ForwardStub` trong stubs.ts, QB-03).
 * Kras dùng trong `CommandForwarder` (KR-05) và viết test bằng bản giả cài interface này,
 * không cần chờ RpcClient thật.
 */
import type { ForwardArgs, ForwardReply, NodeId, WhoIsGMReply } from '../shared/envelope';

export interface ForwardPort {
  /** Gửi lệnh cho GM `to`; timeout → reply `{ok:false, reason:'TIMEOUT'}`, không ném lỗi. */
  forward(to: NodeId, cmd: ForwardArgs, timeoutMs: number): Promise<ForwardReply>;
  /** Hỏi một node xem GM hiện tại là ai. `null` nếu node đó không trả lời kịp. */
  whoIsGM(ask: NodeId, timeoutMs: number): Promise<WhoIsGMReply | null>;
}
