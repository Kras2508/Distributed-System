/**
 * Envelope chung cho mọi message giữa node (docs/08-protocol.md §8.1).
 * HỢP ĐỒNG — owner: Qbao. Đổi file này cần PR riêng, cả hai approve.
 */
import type { LogEntry, ProposedEntry } from '../ports/action-log.port';

export type NodeId = number;

export type MessageType =
  | 'RequestVote'
  | 'RequestVoteReply'
  | 'AppendEntries'
  | 'AppendEntriesReply'
  | 'Forward'
  | 'ForwardReply'
  | 'WhoIsGM'
  | 'WhoIsGMReply'
  | 'StatsPrepare'
  | 'StatsPrepareReply'
  | 'StatsDecision'
  | 'StatsDecisionReply';

export interface Envelope<P = unknown> {
  type: MessageType;
  /** term của người gửi — fencing token (FR-M3-05). */
  term: number;
  /** Lamport clock của người gửi, sau tick (FR-M5-03). */
  lamport: number;
  senderId: NodeId;
  /**
   * `${senderId}-${incarnation}-${seq}`, duy nhất theo người gửi và theo lần chạy (incarnation = lúc khởi động),
   * để reply cho lần chạy trước khi restart không khớp nhầm. Khác requestId của lệnh client (ProposedEntry).
   */
  requestId: string;
  /** Chỉ có ở reply: requestId của request. */
  replyTo?: string;
  /** (Could) vector clock, FR-M5-05. */
  vclock?: number[];
  payload: P;
}

// ---- Payload từng loại message ----

export interface RequestVoteArgs {
  candidateId: NodeId;
  lastLogTerm: number;
  lastLogOffset: number;
}
export interface RequestVoteReply {
  granted: boolean;
}

export interface AppendEntriesArgs {
  leaderId: NodeId;
  prevTerm: number;
  prevOffset: number;
  entries: LogEntry[];
  commitOffset: number;
}
export interface AppendEntriesReply {
  success: boolean;
  lastOffset: number;
  conflictOffset?: number;
  conflictTerm?: number;
}

export type ForwardArgs = ProposedEntry;
export type ForwardFailure = 'NOT_LEADER' | 'NOT_READY' | 'TIMEOUT' | `REJECTED:${string}`;
export interface ForwardReply {
  ok: boolean;
  offset?: number;
  /** true khi requestId đã được xử lý trước đó (trả kết quả cũ). */
  duplicate?: boolean;
  reason?: ForwardFailure;
  leaderId?: NodeId | null;
}

export interface WhoIsGMReply {
  leaderId: NodeId | null;
  term: number;
}
