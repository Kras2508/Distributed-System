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

/**
 * Term state contract enforced by RpcServer before dispatching incoming requests.
 * `onHigherTerm(t)` must persist `t` (votedFor cleared) and step down; RpcServer only calls it with
 * `t > currentTerm()` and never runs two term checks at once, so it cannot rewind the term.
 */
export interface TermGuard {
  currentTerm(): number;
  onHigherTerm(term: number): Promise<void> | void;
}

/** Construction options for RpcServer. */
export interface RpcServerOptions {
  selfId: NodeId;
  transport: TransportPort;
  clock: LogicalClock;
  termGuard: TermGuard;
  /** Observes a handler or onHigherTerm failure (for logging); the request still gets a reply where one is defined. */
  onHandlerError?: (err: unknown, env: Envelope) => void;
}

type RpcHandler = (from: NodeId, env: Envelope<never>) => Promise<unknown> | unknown;

const REPLY_TYPE_MAP: Partial<Record<MessageType, MessageType>> = {
  RequestVote: 'RequestVoteReply',
  AppendEntries: 'AppendEntriesReply',
  Forward: 'ForwardReply',
  WhoIsGM: 'WhoIsGMReply',
  StatsPrepare: 'StatsPrepareReply',
  StatsDecision: 'StatsDecisionReply',
};

const TERM_FENCED_REJECTIONS: Partial<Record<MessageType, () => unknown>> = {
  RequestVote: (): RequestVoteReply => ({ granted: false }),
  AppendEntries: (): AppendEntriesReply => ({ success: false, lastOffset: 0 }),
};

/**
 * Replies sent when a handler (or the term step before it) throws. A refused vote is always safe, and
 * a Forward caller must learn NOT_LEADER/NOT_READY (with the known leader) to retry at the new GM.
 * Other types get no reply: to the caller that is the same as a lost message (timeout, then retry).
 */
const FAILURE_REPLIES: Partial<Record<MessageType, (err: unknown) => unknown>> = {
  RequestVote: (): RequestVoteReply => ({ granted: false }),
  Forward: (err): ForwardReply =>
    err instanceof NotLeaderError
      ? { ok: false, reason: err.reason, leaderId: err.leaderId }
      : { ok: false, reason: `REJECTED:${err instanceof Error ? err.message : String(err)}` },
};

/**
 * RPC server dispatcher that validates incoming request terms (FR-M3-05),
 * advances the logical clock, invokes registered handlers, and sends replies.
 */
export class RpcServer {
  private readonly selfId: NodeId;
  private readonly transport: TransportPort;
  private readonly clock: LogicalClock;
  private readonly termGuard: TermGuard;
  private readonly onHandlerError?: (err: unknown, env: Envelope) => void;
  private readonly handlers = new Map<MessageType, RpcHandler>();
  private seq = 0;
  /** Tail of the term-check queue: requests compare and raise the term one at a time, in arrival order. */
  private termStep: Promise<void> = Promise.resolve();

  constructor(options: RpcServerOptions) {
    this.selfId = options.selfId;
    this.transport = options.transport;
    this.clock = options.clock;
    this.termGuard = options.termGuard;
    this.onHandlerError = options.onHandlerError;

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

    let result: unknown;
    try {
      const admitted = await this.applyTermRules(from, env, replyType);
      if (!admitted) return;
      result = await handler(from, env as Envelope<never>);
    } catch (err) {
      this.onHandlerError?.(err, env);
      const failure = FAILURE_REPLIES[env.type];
      if (!failure) return;
      result = failure(err);
    }
    this.sendReply(from, replyType, env.requestId, result);
  }

  /**
   * Rejects stale fenced requests and raises the term for newer ones. Queued, so a request compares
   * against the term left by every earlier one: two concurrent term-6 RequestVotes raise the term once.
   */
  private applyTermRules(from: NodeId, env: Envelope, replyType: MessageType): Promise<boolean> {
    const step = this.termStep.then(async () => {
      const currentTerm = this.termGuard.currentTerm();
      const rejectPayload = TERM_FENCED_REJECTIONS[env.type];
      if (env.term < currentTerm && rejectPayload) {
        this.sendReply(from, replyType, env.requestId, rejectPayload());
        return false;
      }
      if (env.term > currentTerm) {
        await this.termGuard.onHigherTerm(env.term);
      }
      return true;
    });
    this.termStep = step.then(
      () => undefined,
      () => undefined,
    );
    return step;
  }

  private sendReply(to: NodeId, type: MessageType, replyTo: string, payload: unknown): void {
    const reply: Envelope = {
      type,
      term: this.termGuard.currentTerm(),
      lamport: this.clock.tick(),
      senderId: this.selfId,
      requestId: `${this.selfId}-${++this.seq}`,
      replyTo,
      payload,
    };
    this.transport.send(to, reply);
  }
}
