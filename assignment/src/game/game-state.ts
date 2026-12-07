import type {
  ApplyResult,
  NightKind,
  Phase,
  PlayerId,
  RoleCard,
  Team,
} from '../shared/types/entries';

export const MIN_PLAYERS = 5;
export const MAX_PLAYERS = 10;

export interface Player {
  playerId: PlayerId;
  name: string;
  tokenHash: string;
  role: RoleCard | null;
  alive: boolean;
  joinedOffset: number;
}

export interface NightActionRecord {
  actorId: PlayerId;
  kind: NightKind;
  targetId: PlayerId;
  offset: number;
}

export type Topic = 'game' | 'wolves' | `player:${PlayerId}`;

export interface DomainEvent {
  topic: Topic;
  name: string;
  data: unknown;
  offset: number;
}

export interface GameState {
  gameId: string;
  phase: Phase;
  round: number;
  seed: number | null;
  hostId: PlayerId | null;
  players: Map<PlayerId, Player>;
  phaseOpenedAt: number;
  phaseDeadlineMs: number;
  phaseClosed: boolean;
  /** Rounds whose NightResolved entry has already been applied (ADR-03). */
  resolvedNightRounds: Set<number>;
  /** Rounds whose VoteTallied entry has already been applied (ADR-03). */
  talliedDayRounds: Set<number>;
  nightActions: Map<PlayerId, NightActionRecord>;
  votes: Map<PlayerId, PlayerId>;
  lastProtected: PlayerId | null;
  processed: Map<string, ApplyResult>;
  clientSeq: Map<PlayerId, number>;
  winner: Team | null;
}

/** Creates a fresh initial GameState in LOBBY phase (KR-02a). */
export function createInitialGameState(gameId: string = 'default'): GameState {
  return {
    gameId,
    phase: 'LOBBY',
    round: 0,
    seed: null,
    hostId: null,
    players: new Map(),
    phaseOpenedAt: 0,
    phaseDeadlineMs: 0,
    phaseClosed: false,
    resolvedNightRounds: new Set(),
    talliedDayRounds: new Set(),
    nightActions: new Map(),
    votes: new Map(),
    lastProtected: null,
    processed: new Map(),
    clientSeq: new Map(),
    winner: null,
  };
}

/** Returns an isolated deep clone of GameState so apply() never mutates its input. */
export function cloneGameState(state: GameState): GameState {
  const players = new Map<PlayerId, Player>();
  for (const [id, player] of state.players) {
    players.set(id, { ...player });
  }
  const nightActions = new Map<PlayerId, NightActionRecord>();
  for (const [id, action] of state.nightActions) {
    nightActions.set(id, { ...action });
  }
  const processed = new Map<string, ApplyResult>();
  for (const [reqId, result] of state.processed) {
    processed.set(reqId, { ...result });
  }
  return {
    gameId: state.gameId,
    phase: state.phase,
    round: state.round,
    seed: state.seed,
    hostId: state.hostId,
    players,
    phaseOpenedAt: state.phaseOpenedAt,
    phaseDeadlineMs: state.phaseDeadlineMs,
    phaseClosed: state.phaseClosed,
    resolvedNightRounds: new Set(state.resolvedNightRounds),
    talliedDayRounds: new Set(state.talliedDayRounds),
    nightActions,
    votes: new Map(state.votes),
    lastProtected: state.lastProtected,
    processed,
    clientSeq: new Map(state.clientSeq),
    winner: state.winner,
  };
}
