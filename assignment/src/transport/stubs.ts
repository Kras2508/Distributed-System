import type { ForwardPort } from '../shared/ports/forward.port';
import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  ForwardArgs,
  ForwardReply,
  NodeId,
  RequestVoteArgs,
  RequestVoteReply,
  WhoIsGMReply,
} from '../shared/types/envelope';
import { RpcClient, RpcTimeoutError } from './rpc';

/** Typed RPC stub for leader election (`RequestVote`). */
export class ElectionStub {
  constructor(
    private readonly rpc: RpcClient,
    private readonly defaultTimeoutMs = 500,
  ) {}

  /** Sends a RequestVote RPC to `to` and returns the responder's term and vote reply. */
  async requestVote(
    to: NodeId,
    args: RequestVoteArgs,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<{ term: number; reply: RequestVoteReply }> {
    const env = await this.rpc.call<RequestVoteArgs, RequestVoteReply>(
      to,
      'RequestVote',
      args,
      timeoutMs,
    );
    return { term: env.term, reply: env.payload };
  }
}

/** Typed RPC stub for log replication and heartbeats (`AppendEntries`). */
export class ReplicationStub {
  constructor(
    private readonly rpc: RpcClient,
    private readonly defaultTimeoutMs = 500,
  ) {}

  /** Sends an AppendEntries RPC to `to` and returns the responder's term and reply. */
  async appendEntries(
    to: NodeId,
    args: AppendEntriesArgs,
    timeoutMs = this.defaultTimeoutMs,
  ): Promise<{ term: number; reply: AppendEntriesReply }> {
    const env = await this.rpc.call<AppendEntriesArgs, AppendEntriesReply>(
      to,
      'AppendEntries',
      args,
      timeoutMs,
    );
    return { term: env.term, reply: env.payload };
  }
}

/**
 * Typed RPC stub implementing ForwardPort for forwarding client commands to the GM
 * and discovering the current GM via WhoIsGM.
 */
export class ForwardStub implements ForwardPort {
  constructor(private readonly rpc: RpcClient) {}

  /**
   * Forwards a proposed command to `to`. Never rejects (ForwardPort): any failure to get a reply (timeout,
   * client closed, term step failed) is `{ ok: false, reason: 'TIMEOUT' }`, so the caller retries with
   * the same requestId and the GM deduplicates it.
   */
  async forward(to: NodeId, cmd: ForwardArgs, timeoutMs: number): Promise<ForwardReply> {
    try {
      const env = await this.rpc.call<ForwardArgs, ForwardReply>(to, 'Forward', cmd, timeoutMs);
      return env.payload;
    } catch {
      return { ok: false, reason: 'TIMEOUT' };
    }
  }

  /** Queries `ask` for the current GM; `null` if no reply arrives (timeout or any other failure). Never rejects. */
  async whoIsGM(ask: NodeId, timeoutMs: number): Promise<WhoIsGMReply | null> {
    try {
      const env = await this.rpc.call<Record<string, never>, WhoIsGMReply>(
        ask,
        'WhoIsGM',
        {},
        timeoutMs,
      );
      return env.payload;
    } catch {
      return null;
    }
  }
}
