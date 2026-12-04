import type { LogicalClock } from '../shared/ports/clock.port';
import type { TransportPort } from '../shared/ports/transport.port';
import type {
  AppendEntriesReply,
  Envelope,
  MessageType,
  NodeId,
  RequestVoteReply,
} from '../shared/types/envelope';

/** Error thrown when an RPC call does not receive a reply before its timeout expires. */
export class RpcTimeoutError extends Error {
  constructor(
    message = 'RPC request timed out',
    public readonly to?: NodeId,
    public readonly type?: MessageType,
    public readonly timeoutMs?: number,
  ) {
    super(message);
    this.name = 'RpcTimeoutError';
  }
}

export { RpcTimeoutError as RpcTimeout };

/** Term state contract enforced by RpcServer before dispatching incoming requests. */
export interface TermGuard {
  currentTerm(): number;
  onHigherTerm(term: number): Promise<void> | void;
}

/** Timer scheduler abstraction so tests can inject custom timers or use Jest fake timers. */
export interface RpcScheduler {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

/** Construction options for RpcClient. */
export interface RpcClientOptions {
  selfId: NodeId;
  transport: TransportPort;
  clock: LogicalClock;
  getTerm: () => number;
  onHigherTerm?: (term: number) => Promise<void> | void;
  scheduler?: RpcScheduler;
}

/** Construction options for RpcServer. */
export interface RpcServerOptions {
  selfId: NodeId;
  transport: TransportPort;
  clock: LogicalClock;
  termGuard: TermGuard;
}

interface PendingCall {
  resolve: (env: Envelope<never>) => void;
  reject: (err: unknown) => void;
  timer: unknown;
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
 * Request/reply RPC client layered over a one-way TransportPort.
 * Correlates replies via `replyTo`, enforces per-call timeouts, and advances the logical clock.
 */
export class RpcClient {
  private readonly selfId: NodeId;
  private readonly transport: TransportPort;
  private readonly clock: LogicalClock;
  private readonly getTerm: () => number;
  private readonly onHigherTerm?: (term: number) => Promise<void> | void;
  private readonly scheduler: RpcScheduler;
  private readonly pending = new Map<string, PendingCall>();
  private seq = 0;
  private closed = false;

  constructor(options: RpcClientOptions) {
    this.selfId = options.selfId;
    this.transport = options.transport;
    this.clock = options.clock;
    this.getTerm = options.getTerm;
    this.onHigherTerm = options.onHigherTerm;
    this.scheduler = options.scheduler ?? {
      setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    };

    this.transport.onMessage((_from, env) => {
      void this.handleReply(env);
    });
  }

  /** Sends an RPC request and resolves with the matching reply envelope, or rejects with RpcTimeoutError. */
  call<TReq, TRes>(
    to: NodeId,
    type: MessageType,
    payload: TReq,
    timeoutMs: number,
  ): Promise<Envelope<TRes>> {
    if (this.closed) {
      return Promise.reject(new Error('RpcClient is closed'));
    }

    const requestId = `${this.selfId}-${++this.seq}`;
    const env: Envelope<TReq> = {
      type,
      term: this.getTerm(),
      lamport: this.clock.tick(),
      senderId: this.selfId,
      requestId,
      payload,
    };

    return new Promise<Envelope<TRes>>((resolve, reject) => {
      const entry: PendingCall = {
        resolve: resolve as (env: Envelope<never>) => void,
        reject,
        timer: undefined,
      };
      this.pending.set(requestId, entry);
      entry.timer = this.scheduler.setTimeout(() => {
        if (!this.pending.delete(requestId)) {
          return;
        }
        reject(
          new RpcTimeoutError(
            `RPC ${type} to node ${to} timed out after ${timeoutMs}ms`,
            to,
            type,
            timeoutMs,
          ),
        );
      }, timeoutMs);

      this.transport.send(to, env);
    });
  }

  /** Sends a one-way message without registering a pending reply handler. */
  notify<TReq>(to: NodeId, type: MessageType, payload: TReq): void {
    if (this.closed) {
      return;
    }
    const env: Envelope<TReq> = {
      type,
      term: this.getTerm(),
      lamport: this.clock.tick(),
      senderId: this.selfId,
      requestId: `${this.selfId}-${++this.seq}`,
      payload,
    };
    this.transport.send(to, env);
  }

  /** Clears all pending timeout timers and rejects all in-flight RPC calls. */
  close(): void {
    this.closed = true;
    for (const entry of this.pending.values()) {
      this.scheduler.clearTimeout(entry.timer);
      entry.reject(new Error('RpcClient closed'));
    }
    this.pending.clear();
  }

  private async handleReply(env: Envelope): Promise<void> {
    if (env.replyTo === undefined) {
      return;
    }
    const entry = this.pending.get(env.replyTo);
    if (!entry) {
      return;
    }
    this.pending.delete(env.replyTo);
    this.scheduler.clearTimeout(entry.timer);
    this.clock.onReceive(env.lamport);

    try {
      if (env.term > this.getTerm() && this.onHigherTerm) {
        await this.onHigherTerm(env.term);
      }
      entry.resolve(env as Envelope<never>);
    } catch (err) {
      entry.reject(err);
    }
  }
}

/**
 * RPC server dispatcher that validates incoming request terms (FR-M3-05),
 * advances the logical clock, invokes registered handlers, and sends replies.
 */
export class RpcServer {
  private readonly selfId: NodeId;
  private readonly transport: TransportPort;
  private readonly clock: LogicalClock;
  private readonly termGuard: TermGuard;
  private readonly handlers = new Map<MessageType, RpcHandler>();
  private seq = 0;

  constructor(options: RpcServerOptions) {
    this.selfId = options.selfId;
    this.transport = options.transport;
    this.clock = options.clock;
    this.termGuard = options.termGuard;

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

    const currentTerm = this.termGuard.currentTerm();
    const rejectPayload = TERM_FENCED_REJECTIONS[env.type];
    if (env.term < currentTerm && rejectPayload) {
      this.sendReply(from, replyType, env.requestId, rejectPayload());
      return;
    }
    if (env.term > currentTerm) {
      await this.termGuard.onHigherTerm(env.term);
    }

    const result = await handler(from, env as Envelope<never>);
    this.sendReply(from, replyType, env.requestId, result);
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
