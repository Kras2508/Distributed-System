/**
 * Các loại entry trong log (docs/05-data-model.md §5.3).
 * HỢP ĐỒNG — owner: Kras. Lõi cụm chỉ lưu và chuyển, không đọc payload (trừ NoOp).
 */

export type Phase = 'LOBBY' | 'NIGHT' | 'DAY' | 'ENDED';
export type RoleCard = 'WOLF' | 'GUARD' | 'SEER' | 'VILLAGER';
export type NightKind = 'kill' | 'protect' | 'inspect';
export type Team = 'WOLVES' | 'VILLAGERS';
export type PlayerId = string;

export interface EntryPayloads {
  NoOp: Record<string, never>;
  PlayerJoined: { playerId: PlayerId; name: string; tokenHash: string };
  /** Bắt đầu ván; GM gửi thay cho host sau khi kiểm hostId trong apply. */
  GameStarted: { seed: number; requestedBy: PlayerId };
  PhaseStarted: { phase: 'NIGHT' | 'DAY'; round: number; deadlineMs: number };
  NightAction: { kind: NightKind; targetId: PlayerId };
  CastVote: { targetId: PlayerId };
  PhaseClosed: { phase: 'NIGHT' | 'DAY'; round: number; reason: 'all' | 'timeout' };
  NightResolved: { round: number; deaths: PlayerId[]; seerResult: { seerId: PlayerId; targetId: PlayerId; isWolf: boolean } | null };
  VoteTallied: { round: number; hanged: PlayerId | null; counts: Record<PlayerId, number> };
  GameEnded: { winner: Team };
  /** (Could) 2PC với Stats service. */
  StatsTxPrepare: { txId: string };
  StatsTxDecision: { txId: string; decision: 'COMMIT' | 'ABORT' };
  StatsTxDone: { txId: string };
}

export type EntryType = keyof EntryPayloads;
export type EntryPayload<T extends EntryType = EntryType> = EntryPayloads[T];

export const ENTRY_TYPES: readonly EntryType[] = [
  'NoOp', 'PlayerJoined', 'GameStarted', 'PhaseStarted', 'NightAction', 'CastVote',
  'PhaseClosed', 'NightResolved', 'VoteTallied', 'GameEnded',
  'StatsTxPrepare', 'StatsTxDecision', 'StatsTxDone',
] as const;

export type RejectReason =
  | 'STALE'            // clientSeq ≤ seq đã commit (FR-M5-02)
  | 'BAD_TOKEN'
  | 'WRONG_PHASE'
  | 'PHASE_CLOSED'
  | 'NOT_ALIVE'
  | 'WRONG_ROLE'
  | 'BAD_TARGET'
  | 'SAME_PROTECT_TWICE'
  | 'ROOM_FULL'
  | 'GAME_STARTED'
  | 'NOT_HOST'
  | 'NOT_ENOUGH_PLAYERS';

export interface ApplyResult {
  ok: boolean;
  offset: number;
  reason?: RejectReason;
}
