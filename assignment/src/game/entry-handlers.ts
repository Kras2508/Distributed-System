import type { LogEntry } from '../shared/ports/action-log.port';
import type { EntryPayloads, PlayerId, RejectReason, RoleCard } from '../shared/types/entries';
import { MAX_PLAYERS, MIN_PLAYERS, type DomainEvent, type GameState, type Topic } from './game-state';
import { RoleAssigner } from './role-assigner';

/**
 * Per-entry rules of apply (KR-02e, FR-M7-04, ADR-02). Each handler mutates the CLONED state it receives
 * (never the caller's input) and returns a rejection reason, 'ignored' for a system entry that does not fit
 * the current phase (ADR-03 duplicates), or the domain events to publish.
 */
export type HandlerOutcome = { reject: RejectReason } | { ignored: true } | { events: DomainEvent[] };

type Handler<T extends keyof EntryPayloads> = (s: GameState, e: LogEntry<T>) => HandlerOutcome;

const NIGHT_ROLE: Record<EntryPayloads['NightAction']['kind'], RoleCard> = {
  kill: 'WOLF',
  protect: 'GUARD',
  inspect: 'SEER',
};

const roleAssigner = new RoleAssigner();

function ev(entry: LogEntry, topic: Topic, name: string, data: unknown): DomainEvent {
  return { topic, name, data, offset: entry.offset };
}

function isAlive(s: GameState, id: PlayerId | undefined): boolean {
  return id !== undefined && s.players.get(id)?.alive === true;
}

const ignored: HandlerOutcome = { ignored: true };

const playerJoined: Handler<'PlayerJoined'> = (s, e) => {
  const { playerId, name, tokenHash } = e.payload;
  if (s.phase !== 'LOBBY' || s.seed !== null) return { reject: 'GAME_STARTED' };
  if (s.players.has(playerId)) return { reject: 'BAD_TARGET' };
  if (s.players.size >= MAX_PLAYERS) return { reject: 'ROOM_FULL' };
  s.players.set(playerId, { playerId, name, tokenHash, role: null, alive: true, joinedOffset: e.offset });
  if (s.hostId === null) s.hostId = playerId;
  return { events: [ev(e, 'game', 'PlayerJoined', { playerId, name })] };
};

const gameStarted: Handler<'GameStarted'> = (s, e) => {
  if (s.phase !== 'LOBBY' || s.seed !== null) return { reject: 'GAME_STARTED' };
  if (e.payload.requestedBy !== s.hostId) return { reject: 'NOT_HOST' };
  if (s.players.size < MIN_PLAYERS) return { reject: 'NOT_ENOUGH_PLAYERS' };
  s.seed = e.payload.seed;
  const roles = roleAssigner.assign([...s.players.keys()], e.payload.seed);
  const events: DomainEvent[] = [];
  const wolves: PlayerId[] = [];
  for (const [id, role] of [...roles.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    s.players.get(id)!.role = role;
    if (role === 'WOLF') wolves.push(id);
    events.push(ev(e, `player:${id}`, 'RoleAssigned', { role }));
  }
  events.push(ev(e, 'wolves', 'WolfTeam', { wolves }));
  return { events };
};

const phaseStarted: Handler<'PhaseStarted'> = (s, e) => {
  const { phase, round, deadlineMs } = e.payload;
  const firstNight = phase === 'NIGHT' && round === 1 && s.phase === 'LOBBY' && s.seed !== null;
  const nextNight = phase === 'NIGHT' && s.phase === 'DAY' && round === s.round + 1 && s.talliedDayRounds.has(s.round);
  const nextDay = phase === 'DAY' && s.phase === 'NIGHT' && round === s.round && s.resolvedNightRounds.has(round);
  if (!firstNight && !nextNight && !nextDay) return ignored;
  s.phase = phase;
  s.round = round;
  s.phaseDeadlineMs = deadlineMs;
  s.phaseOpenedAt = e.offset;
  s.phaseClosed = false;
  s.nightActions.clear();
  s.votes.clear();
  return { events: [ev(e, 'game', 'PhaseStarted', { phase, round, deadlineMs })] };
};

function openPhaseCheck(s: GameState, phase: 'NIGHT' | 'DAY', actor: PlayerId | undefined): RejectReason | null {
  if (s.phase !== phase) return 'WRONG_PHASE';
  if (s.phaseClosed) return 'PHASE_CLOSED';
  if (!isAlive(s, actor)) return 'NOT_ALIVE';
  return null;
}

const nightAction: Handler<'NightAction'> = (s, e) => {
  const actorId = e.clientId;
  const { kind, targetId } = e.payload;
  const bad = openPhaseCheck(s, 'NIGHT', actorId);
  if (bad) return { reject: bad };
  const actor = s.players.get(actorId!)!;
  if (actor.role !== NIGHT_ROLE[kind]) return { reject: 'WRONG_ROLE' };
  if (!isAlive(s, targetId)) return { reject: 'BAD_TARGET' };
  const target = s.players.get(targetId)!;
  if (kind === 'kill' && target.role === 'WOLF') return { reject: 'BAD_TARGET' };
  if (kind === 'inspect' && targetId === actorId) return { reject: 'BAD_TARGET' };
  if (kind === 'protect' && targetId === s.lastProtected) return { reject: 'SAME_PROTECT_TWICE' };
  s.nightActions.set(actor.playerId, { actorId: actor.playerId, kind, targetId, offset: e.offset });
  return { events: kind === 'kill' ? [ev(e, 'wolves', 'WolfAction', { actorId, targetId })] : [] };
};

const castVote: Handler<'CastVote'> = (s, e) => {
  const voterId = e.clientId;
  const bad = openPhaseCheck(s, 'DAY', voterId);
  if (bad) return { reject: bad };
  if (!isAlive(s, e.payload.targetId)) return { reject: 'BAD_TARGET' };
  s.votes.set(voterId!, e.payload.targetId);
  return { events: [ev(e, 'game', 'VoteCast', { voterId, targetId: e.payload.targetId })] };
};

const phaseClosed: Handler<'PhaseClosed'> = (s, e) => {
  const { phase, round, reason } = e.payload;
  if (s.phase !== phase || s.round !== round || s.phaseClosed) return ignored;
  s.phaseClosed = true;
  return { events: [ev(e, 'game', 'PhaseClosed', { phase, round, reason })] };
};

function kill(s: GameState, ids: readonly PlayerId[]): void {
  for (const id of ids) {
    const p = s.players.get(id);
    if (p) p.alive = false;
  }
}

const nightResolved: Handler<'NightResolved'> = (s, e) => {
  const { round, deaths, seerResult } = e.payload;
  if (s.phase !== 'NIGHT' || s.round !== round || !s.phaseClosed || s.resolvedNightRounds.has(round)) return ignored;
  s.resolvedNightRounds.add(round);
  const guard = [...s.nightActions.values()].find((a) => a.kind === 'protect');
  s.lastProtected = guard ? guard.targetId : null;
  kill(s, deaths);
  const events = [ev(e, 'game', 'NightResult', { deaths: [...deaths] })];
  if (seerResult) {
    const { targetId, isWolf } = seerResult;
    events.push(ev(e, `player:${seerResult.seerId}`, 'SeerResult', { targetId, isWolf }));
  }
  return { events };
};

const voteTallied: Handler<'VoteTallied'> = (s, e) => {
  const { round, hanged, counts } = e.payload;
  if (s.phase !== 'DAY' || s.round !== round || !s.phaseClosed || s.talliedDayRounds.has(round)) return ignored;
  s.talliedDayRounds.add(round);
  if (hanged !== null) kill(s, [hanged]);
  return { events: [ev(e, 'game', 'VoteTallied', { hanged, counts: { ...counts } })] };
};

const gameEnded: Handler<'GameEnded'> = (s, e) => {
  if (s.phase === 'ENDED' || s.seed === null) return ignored;
  s.phase = 'ENDED';
  s.winner = e.payload.winner;
  const roles: Record<PlayerId, RoleCard | null> = {};
  for (const id of [...s.players.keys()].sort()) roles[id] = s.players.get(id)!.role;
  return { events: [ev(e, 'game', 'GameEnded', { winner: e.payload.winner, roles })] };
};

const noChange: HandlerOutcome = { events: [] };

export const HANDLERS: { [T in keyof EntryPayloads]: Handler<T> } = {
  NoOp: () => noChange,
  PlayerJoined: playerJoined,
  GameStarted: gameStarted,
  PhaseStarted: phaseStarted,
  NightAction: nightAction,
  CastVote: castVote,
  PhaseClosed: phaseClosed,
  NightResolved: nightResolved,
  VoteTallied: voteTallied,
  GameEnded: gameEnded,
  // (Could) KR-10: the 2PC decision only needs to be in the log; game state is unaffected.
  StatsTxPrepare: () => noChange,
  StatsTxDecision: () => noChange,
  StatsTxDone: () => noChange,
};
