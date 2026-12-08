import type { LogicalClock } from '../shared/ports/clock.port';
import type { TransportPort } from '../shared/ports/transport.port';
import type { Envelope, MessageType, NodeId } from '../shared/types/envelope';
import { REPLY_TYPE_MAP } from './rpc-server';
import type { TermGate } from './term-gate';

export { RpcServer, type RpcServerOptions, type TermGuard } from './rpc-server';
export { TermGate } from './term-gate';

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
  /** The gate shared with this node's RpcServer; a reply with a higher term raises the term through it (FR-M3-05). */
  termGate: TermGate;
  scheduler?: RpcScheduler;
  /** Distinguishes this client's requestIds from an earlier run's (default: start time, base 36). */
  incarnation?: string;
}

interface PendingCall {
  to: NodeId;
  replyType: MessageType | undefined;
  resolve: (env: Envelope<never>) => void;
  reject: (err: unknown) => void;
  timer: unknown;
}

/**
 * Request/reply RPC client layered over a one-way TransportPort.
 * Correlates replies via `replyTo`, enforces per-call timeouts, and advances the logical clock.
 */
export class RpcClient {
  private readonly selfId: NodeId;
  private readonly transport: TransportPort;
  private readonly clock: LogicalClock;
  private readonly termGate: TermGate;
  private readonly incarnation: string;
  private readonly scheduler: RpcScheduler;
  private readonly pending = new Map<string, PendingCall>();
  private seq = 0;
  private closed = false;

  constructor(options: RpcClientOptions) {
    this.selfId = options.selfId;
    this.transport = options.transport;
    this.clock = options.clock;
    this.termGate = options.termGate;
    this.incarnation = options.incarnation ?? Date.now().toString(36);
    this.scheduler = options.scheduler ?? {
      setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    };

    this.transport.onMessage((from, env) => {
      void this.handleReply(from, env);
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

    const requestId = this.nextRequestId();
    const env: Envelope<TReq> = {
      type,
      term: this.termGate.currentTerm(),
      lamport: this.clock.tick(),
      senderId: this.selfId,
      requestId,
      payload,
    };

    return new Promise<Envelope<TRes>>((resolve, reject) => {
      const entry: PendingCall = {
        to,
        replyType: REPLY_TYPE_MAP[type],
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
      term: this.termGate.currentTerm(),
      lamport: this.clock.tick(),
      senderId: this.selfId,
      requestId: this.nextRequestId(),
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

  private nextRequestId(): string {
    return `${this.selfId}-${this.incarnation}-${++this.seq}`;
  }

  private async handleReply(from: NodeId, env: Envelope): Promise<void> {
    if (env.replyTo === undefined) {
      return;
    }
    // Every received message is a Lamport receive event, even a late or unknown reply whose payload is dropped.
    this.clock.onReceive(env.lamport);
    const entry = this.pending.get(env.replyTo);
    // Only the callee's reply of the expected type settles the call; any other payload is dropped.
    const match = entry !== undefined && entry.to === from && entry.replyType === env.type ? entry : undefined;
    if (match) {
      this.pending.delete(env.replyTo);
      this.scheduler.clearTimeout(match.timer);
    }

    try {
      // The term rule applies to every reply received (FR-M3-05): late, notify() or unmatched replies too.
      if (env.term > this.termGate.currentTerm()) {
        await this.termGate.onHigherTerm(env.term);
      }
      match?.resolve(env as Envelope<never>);
    } catch (err) {
      match?.reject(err);
    }
  }
}
