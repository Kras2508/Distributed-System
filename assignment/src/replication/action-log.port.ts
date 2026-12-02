/**
 * ActionLogPort — điểm ghép DUY NHẤT giữa lõi cụm (Qbao) và game (Kras).
 * HỢP ĐỒNG — owner: Qbao. Đổi file này cần PR riêng, cả hai approve.
 *
 * Bất biến Qbao đảm bảo:
 *  - onCommitted được gọi đúng một lần cho mỗi offset, theo offset tăng dần liên tục,
 *    trên MỌI node (GM lẫn backup), kể cả khi replay lúc khởi động.
 *  - Mọi node gọi onCommitted với cùng entry tại cùng offset.
 *  - propose() chỉ resolve sau khi entry đã commit (nằm trên đa số, FR-M4-03).
 */
import type { NodeId } from '../shared/envelope';
import type { Role } from '../shared/status';
import type { EntryPayload, EntryType } from '../game/entries';

export interface ProposedEntry<T extends EntryType = EntryType> {
  type: T;
  requestId?: string;
  clientId?: string;
  clientSeq?: number;
  payload: EntryPayload<T>;
}

export interface LogEntry<T extends EntryType = EntryType> extends ProposedEntry<T> {
  term: number;
  offset: number;
  /** Chỉ để quan sát (gộp log), KHÔNG dùng trong apply. */
  lamport?: number;
}

export interface ProposeResult {
  offset: number;
  term: number;
}

export interface RoleInfo {
  role: Role;
  term: number;
  leaderId: NodeId | null;
  /** GM và NoOp của term mình đã commit (FR-M3-06). */
  ready: boolean;
}

export class NotLeaderError extends Error {
  constructor(public readonly leaderId: NodeId | null, public readonly reason: 'NOT_LEADER' | 'NOT_READY') {
    super(reason);
  }
}

export interface ActionLogPort {
  /** Chỉ gọi trên GM. Node khác → reject NotLeaderError (việc forward thuộc CommandForwarder). */
  propose(entry: ProposedEntry): Promise<ProposeResult>;
  onCommitted(handler: (entry: LogEntry) => void): void;
  onRoleChanged(handler: (info: RoleInfo) => void): void;
  lastApplied(): number;
  roleInfo(): RoleInfo;
}
