import type { DomainEvent } from '../game/game-state';
import type { ProposedEntry } from '../shared/ports/action-log.port';
import type { NightKind, PlayerId } from '../shared/types/entries';
import type { ClientAck } from './command-forwarder';
import type { GameNode } from './game-node';
import type { TokenService } from './token.service';

export interface Submitter {
  submit(cmd: ProposedEntry): Promise<ClientAck>;
}

export interface GameServiceDeps {
  nodeId: number;
  node: GameNode;
  forwarder: Submitter;
  tokens: TokenService;
  /** Unique id generator for playerIds (ADR-07: `p-${nodeId}-${uuid}`). */
  newId: () => string;
  /** Seed for GameStarted, drawn before append and stored in the payload (ADR-08). */
  newSeed: () => number;
}

interface Auth { playerId: PlayerId; token: string }
interface Req { requestId: string; clientSeq: number }

export type JoinAck = { ok: true; playerId: PlayerId; token: string; offset: number } | { ok: false; reason: string };
export type ResumeAck = { ok: true; missed: DomainEvent[]; rooms: string[] } | { ok: false; reason: string };

const KINDS: readonly NightKind[] = ['kill', 'protect', 'inspect'];
const MAX_JOINS = 1000;

function isReq<T extends Partial<Req>>(m: T): m is T & Req {
  return typeof m.requestId === 'string' && m.requestId.length > 0 && Number.isSafeInteger(m.clientSeq);
}

/**
 * Client protocol of docs/08 §8.2 without the transport (KR-04c, KR-06): validates input, checks the token
 * against this node's applied state, builds the log entry and submits it through the CommandForwarder.
 * Socket.IO specifics (rooms, acks) live in GameGateway.
 */
export class GameService {
  /**
   * Joins in flight or succeeded, so a retried join on this node returns the same token (ADR-06). A failed join is
   * removed so a retry with the same requestId really tries again; the oldest entries are evicted past MAX_JOINS.
   */
  private readonly joins = new Map<string, Promise<JoinAck>>();

  constructor(private readonly deps: GameServiceDeps) {}

  join(msg: Partial<Req & { name: string }>): Promise<JoinAck> {
    if (!isReq(msg) || typeof msg.name !== 'string' || msg.name.trim() === '' || msg.name.length > 32) {
      return Promise.resolve({ ok: false, reason: 'BAD_REQUEST' });
    }
    const requestId = msg.requestId;
    const cached = this.joins.get(requestId);
    if (cached) return cached;
    const answer = this.submitJoin(msg as Req & { name: string }).then((ack) => {
      if (!ack.ok) this.joins.delete(requestId);
      return ack;
    });
    this.joins.set(requestId, answer);
    if (this.joins.size > MAX_JOINS) this.joins.delete(this.joins.keys().next().value!);
    return answer;
  }

  private async submitJoin(msg: Req & { name: string }): Promise<JoinAck> {
    const playerId = `p-${this.deps.nodeId}-${this.deps.newId()}`;
    const { token, tokenHash } = this.deps.tokens.issue();
    const ack = await this.deps.forwarder.submit({
      type: 'PlayerJoined', requestId: msg.requestId, clientId: playerId, clientSeq: msg.clientSeq, payload: { playerId, name: msg.name.trim(), tokenHash },
    });
    if (!ack.ok) return { ok: false, reason: ack.reason ?? 'REJECTED' };
    // The GM dedups by requestId: if an earlier attempt of this join (via another node) won, our playerId/token are
    // not in the log. Never hand out a token that cannot work; the client must join again with a new requestId.
    if (this.deps.node.state.players.get(playerId)?.tokenHash !== tokenHash) return { ok: false, reason: 'JOIN_LOST' };
    return { ok: true, playerId, token, offset: ack.offset! };
  }

  start(msg: Partial<Auth & Req>): Promise<ClientAck> {
    return this.authed(msg, (playerId) => ({ type: 'GameStarted', payload: { seed: this.deps.newSeed(), requestedBy: playerId } }));
  }

  nightAction(msg: Partial<Auth & Req & { kind: NightKind; targetId: PlayerId }>): Promise<ClientAck> {
    if (!KINDS.includes(msg.kind as NightKind) || typeof msg.targetId !== 'string') return Promise.resolve({ ok: false, reason: 'BAD_REQUEST' });
    return this.authed(msg, () => ({ type: 'NightAction', payload: { kind: msg.kind!, targetId: msg.targetId! } }));
  }

  castVote(msg: Partial<Auth & Req & { targetId: PlayerId }>): Promise<ClientAck> {
    if (typeof msg.targetId !== 'string') return Promise.resolve({ ok: false, reason: 'BAD_REQUEST' });
    return this.authed(msg, () => ({ type: 'CastVote', payload: { targetId: msg.targetId! } }));
  }

  /** Resume on any node (FR-M8-04): events after lastOffset the player may see, and the rooms to rejoin. */
  resume(msg: Partial<Auth & { lastOffset: number }>): ResumeAck {
    if (!this.verify(msg)) return { ok: false, reason: 'BAD_TOKEN' };
    const lastOffset = Number.isSafeInteger(msg.lastOffset) ? msg.lastOffset! : 0;
    const state = this.deps.node.state;
    return { ok: true, missed: this.deps.node.publisher.replayFrom(state, msg.playerId!, lastOffset), rooms: this.rooms(msg.playerId!) };
  }

  /** Public view plus the caller's own role; other roles only once the game has ended (NFR-SEC-01). */
  view(msg: Partial<Auth>): Record<string, unknown> {
    if (!this.verify(msg)) return { ok: false, reason: 'BAD_TOKEN' };
    const s = this.deps.node.state;
    const ended = s.phase === 'ENDED';
    const players = [...s.players.values()]
      .sort((a, b) => a.joinedOffset - b.joinedOffset)
      .map((p) => ({ playerId: p.playerId, name: p.name, alive: p.alive, ...(ended ? { role: p.role } : {}) }));
    return {
      ok: true, phase: s.phase, round: s.round, phaseClosed: s.phaseClosed, deadlineMs: s.phaseDeadlineMs, hostId: s.hostId,
      winner: s.winner, players, you: { playerId: msg.playerId, role: s.players.get(msg.playerId!)!.role },
      lastOffset: this.deps.node.applied.lastApplied,
    };
  }

  rooms(playerId: PlayerId): string[] {
    return this.deps.node.publisher.roomsFor(this.deps.node.state, playerId);
  }

  verify<T extends Partial<Auth>>(msg: T): msg is T & Auth {
    return typeof msg.playerId === 'string' && this.deps.tokens.verify(this.deps.node.state, msg.playerId, msg.token);
  }

  private authed(msg: Partial<Auth & Req>, build: (playerId: PlayerId) => Pick<ProposedEntry, 'type' | 'payload'>): Promise<ClientAck> {
    if (!isReq(msg)) return Promise.resolve({ ok: false, reason: 'BAD_REQUEST' });
    if (!this.verify(msg)) return Promise.resolve({ ok: false, reason: 'BAD_TOKEN' });
    const entry = { ...build(msg.playerId), requestId: msg.requestId, clientId: msg.playerId, clientSeq: msg.clientSeq } as ProposedEntry;
    return this.deps.forwarder.submit(entry);
  }
}
