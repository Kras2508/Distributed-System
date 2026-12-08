import { NotLeaderError } from '../shared/ports/action-log.port';
import type { LogicalClock } from '../shared/ports/clock.port';
import type { TransportPort } from '../shared/ports/transport.port';
import type {
  AppendEntriesReply,
  Envelope,
  ForwardReply,
  MessageType,
  NodeId,
  RequestVoteReply,
} from '../shared/types/envelope';
import { RequestIds } from './request-ids';
import type { TermGate } from './term-gate';

export type { TermGuard } from './term-gate';

/** Construction options for RpcServer. */
export interface RpcServerOptions {
  selfId: NodeId;
  transport: TransportPort;
  clock: LogicalClock;
  /** The TermGate shared with this node's RpcClient (one gate per node). */
  termGate: TermGate;
  /** The requestId source shared with this node's RpcClient, so replies and requests never share an id (default: a new one). */
  requestIds?: RequestIds;
  /** Observes a handler or onHigherTerm failure (for logging); the request still gets a reply where one is defined. */
  onHandlerError?: (err: unknown, env: Envelope) => void;
}

/** A reply payload stamped with the term at which it was decided; an `undefined` payload sends nothing. */
interface TermedPayload {
  term: number;
  payload: unknown;
}

type RpcHandler = (from: NodeId, env: Envelope<never>) => Promise<unknown> | unknown;

export const REPLY_TYPE_MAP: Partial<Record<MessageType, MessageType>> = {
  RequestVote: 'RequestVoteReply',
  AppendEntries: 'AppendEntriesReply',
  Forward: 'ForwardReply',
  WhoIsGM: 'WhoIsGMReply',
  StatsPrepare: 'StatsPrepareReply',
  StatsDecision: 'StatsDecisionReply',
};

/**
 * Requests fenced by term (FR-M3-05): a lower term is rejected with this payload (`undefined` = dropped
 * without a reply) and the request is decided inside its TermGate step. Forward and WhoIsGM are not
 * fenced on purpose: they carry no term-scoped decision, and a node with a stale term must still be
 * able to forward a client command or ask who the GM is (the GM re-checks its own role on propose).
 */
const TERM_FENCED_REJECTIONS: Partial<Record<MessageType, () => unknown>> = {
  RequestVote: (): RequestVoteReply => ({ granted: false }),
  AppendEntries: (): AppendEntriesReply => ({ success: false, lastOffset: 0 }),
  // Stats 2PC messages come from the GM: a deposed GM's prepare/decision is ignored.
  StatsPrepare: () => undefined,
  StatsDecision: () => undefined,
};

/**
 * Replies sent when a handler (or the term step before it) throws; `undefined` means no reply, which the
 * caller sees as a lost message (TIMEOUT, then retry with the same requestId, deduplicated by the GM).
 * A refused vote is always safe. A Forward caller learns NOT_LEADER/NOT_READY (with the known leader)
 * to retry at the new GM; any other failure may have happened after the entry was appended, so it is
 * not reported as a final REJECTED.
 */
const FAILURE_REPLIES: Partial<Record<MessageType, (err: unknown) => unknown>> = {
  RequestVote: (): RequestVoteReply => ({ granted: false }),
  Forward: (err): ForwardReply | undefined =>
    err instanceof NotLeaderError ? { ok: false, reason: err.reason, leaderId: err.leaderId } : undefined,
};

/**
 * RPC server dispatcher that validates incoming request terms (FR-M3-05),
 * advances the logical clock, invokes registered handlers, and sends replies.
 */
export class RpcServer {
  private readonly selfId: NodeId;
  private readonly transport: TransportPort;
  private readonly clock: LogicalClock;
  private readonly termGate: TermGate;
  private readonly onHandlerError?: (err: unknown, env: Envelope) => void;
  private readonly handlers = new Map<MessageType, RpcHandler>();
  private readonly requestIds: RequestIds;

  constructor(options: RpcServerOptions) {
    this.selfId = options.selfId;
    this.transport = options.transport;
    this.clock = options.clock;
    this.termGate = options.termGate;
    this.onHandlerError = options.onHandlerError;
    this.requestIds = options.requestIds ?? new RequestIds(options.selfId);

    this.transport.onMessage((from, env) => {
      void this.handleRequest(from, env);
    });
  }

  /** Registers a handler for a request MessageType. */
  register<TReq, TRes>(
    type: MessageType,
    handler: (from: NodeId, env: Envelope<TReq>) => Promise<TRes> | TRes,
  ): void {
    if (!REPLY_TYPE_MAP[type]) {
      throw new Error(`Unsupported RPC request type: ${type}`);
    }
    this.handlers.set(type, handler as RpcHandler);
  }

  /** Never rejects: a failing handler is reported and answered, so it cannot crash the process. */
  private async handleRequest(from: NodeId, env: Envelope): Promise<void> {
    if (env.replyTo !== undefined) {
      return;
    }
    const handler = this.handlers.get(env.type);
    const replyType = REPLY_TYPE_MAP[env.type];
    if (!handler || !replyType) {
      return;
    }

    this.clock.onReceive(env.lamport);

    let reply: TermedPayload | null;
    try {
      reply = await this.termGate.run(() => this.fencedStep(handler, from, env));
      if (reply === null) reply = await this.invoke(handler, from, env);
    } catch (err) {
      this.onHandlerError?.(err, env);
      reply = { term: this.termGate.currentTerm(), payload: FAILURE_REPLIES[env.type]?.(err) };
    }
    if (reply.payload === undefined) return;
    this.sendReply(from, replyType, env.requestId, reply);
  }

  /**
   * One TermGate step: rejects a stale fenced request or raises the term for a newer one. A fenced
   * request (RequestVote, AppendEntries) is also decided inside the step, so the term in its reply is
   * the term of the decision: no other request or reply can change the term in between. Fenced
   * handlers therefore must not wait on RPC replies (those raise terms through the same gate).
   * Returns null for an admitted non-fenced request, which runs outside the gate.
   */
  private async fencedStep(handler: RpcHandler, from: NodeId, env: Envelope): Promise<TermedPayload | null> {
    const rejectPayload = TERM_FENCED_REJECTIONS[env.type];
    if (env.term < this.termGate.currentTerm() && rejectPayload) {
      return { term: this.termGate.currentTerm(), payload: rejectPayload() };
    }
    await this.termGate.raiseNow(env.term);
    return rejectPayload ? this.invoke(handler, from, env) : null;
  }

  private async invoke(handler: RpcHandler, from: NodeId, env: Envelope): Promise<TermedPayload> {
    const payload = await handler(from, env as Envelope<never>);
    return { term: this.termGate.currentTerm(), payload };
  }

  private sendReply(to: NodeId, type: MessageType, replyTo: string, reply: TermedPayload): void {
    const envelope: Envelope = {
      type,
      term: reply.term,
      lamport: this.clock.tick(),
      senderId: this.selfId,
      requestId: this.requestIds.next(),
      replyTo,
      payload: reply.payload,
    };
    this.transport.send(to, envelope);
  }
}
