/** Vietnamese labels for roles, phases, events and ack reasons (docs/06 §6.4, docs/08 §8.2). */

export const ROLE: Record<string, { label: string; icon: string; cls: string }> = {
  WOLF: { label: 'Sói', icon: '🐺', cls: 'role-wolf' },
  GUARD: { label: 'Bảo vệ', icon: '🛡️', cls: 'role-guard' },
  SEER: { label: 'Tiên tri', icon: '🔮', cls: 'role-seer' },
  VILLAGER: { label: 'Dân làng', icon: '🧑‍🌾', cls: 'role-villager' },
};

export const PHASE: Record<string, string> = {
  LOBBY: '🏠 Phòng chờ',
  NIGHT: '🌙 Đêm',
  DAY: '☀️ Ngày',
  ENDED: '🏁 Kết thúc',
};

export const TEAM: Record<string, string> = { WOLVES: '🐺 Phe Sói thắng', VILLAGERS: '🧑‍🌾 Phe Dân làng thắng' };

export const REASON: Record<string, string> = {
  STALE: 'lệnh cũ (clientSeq đã dùng)',
  BAD_TOKEN: 'token sai',
  WRONG_PHASE: 'sai pha',
  PHASE_CLOSED: 'pha đã đóng',
  NOT_ALIVE: 'bạn đã chết',
  WRONG_ROLE: 'sai vai',
  BAD_TARGET: 'mục tiêu không hợp lệ',
  SAME_PROTECT_TWICE: 'không được bảo vệ cùng người 2 đêm liền',
  ROOM_FULL: 'phòng đầy (tối đa 10)',
  GAME_STARTED: 'ván đã bắt đầu',
  NOT_HOST: 'chỉ chủ phòng được bắt đầu',
  NOT_ENOUGH_PLAYERS: 'cần ít nhất 5 người',
  BAD_REQUEST: 'yêu cầu sai',
  TIMEOUT: 'hết giờ chờ GM (sẽ gửi lại)',
  NO_RESULT: 'chưa thấy kết quả (sẽ gửi lại)',
  NOT_LEADER: 'node không phải GM (sẽ gửi lại)',
  NOT_READY: 'GM chưa sẵn sàng (sẽ gửi lại)',
  JOIN_LOST: 'join bị mất khi đổi node, hãy join lại',
};

export const COMMAND: Record<string, string> = {
  join: 'Tham gia',
  start: 'Bắt đầu ván',
  nightAction: 'Hành động đêm',
  castVote: 'Bỏ phiếu',
};

export const KIND: Record<string, { label: string; verb: string }> = {
  kill: { label: 'Cắn', verb: 'cắn' },
  protect: { label: 'Bảo vệ', verb: 'bảo vệ' },
  inspect: { label: 'Soi', verb: 'soi' },
};

export const NIGHT_KIND_OF_ROLE: Record<string, 'kill' | 'protect' | 'inspect' | undefined> = {
  WOLF: 'kill',
  GUARD: 'protect',
  SEER: 'inspect',
};

export const reason = (r?: string) => (r ? `${r}: ${REASON[r] ?? r}` : '');
