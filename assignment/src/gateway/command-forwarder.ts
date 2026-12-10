import { NotLeaderError, type ActionLogPort, type ProposedEntry } from '../shared/ports/action-log.port';
import type { ForwardPort } from '../shared/ports/forward.port';
import type { ProcessedResult } from '../shared/ports/hooks.port';
import type { NodeId } from '../shared/types/envelope';
import type { AppliedTracker } from './applied-tracker';

export interface ClientAck {
  ok: boolean;
  offset?: number;
  reason?: string;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface ForwarderDeps {
  selfId: NodeId;
  actionLog: ActionLogPort;
  forward: ForwardPort;
  peers: readonly NodeId[];
  applied: AppliedTracker;
  /** Result of a committed requestId in this node's applied state (lookupProcessed). */
  resultOf: (requestId: string) => ProcessedResult | undefined;
  clock: Clock;
  retryMs?: number;
  maxWaitMs?: number;
  rpcTimeoutMs?: number;
}

type Attempt = { offset: number } | { retry: true; leaderId: NodeId | null } | { fail: string };

/**
 * Sends a client command to the GM and answers only after this node has applied it (KR-05, ADR-05, FR-M1-06/08, FR-M8-05).
 *  - GM and ready → propose locally; otherwise Forward to the known leader;
 *  - NOT_LEADER / NOT_READY / TIMEOUT / unknown leader → ask WhoIsGM, retry every `retryMs` up to `maxWaitMs`,
 *    always with the SAME requestId (the GM dedups it, so retries are safe);
 *  - once an offset is known, wait until lastApplied ≥ offset, then reply with the result recorded by apply
 *    (so a rule violation comes back as {ok:false, reason}).
 */
export class CommandForwarder {
  private readonly retryMs: number;
  private readonly maxWaitMs: number;
  private readonly rpcTimeoutMs: number;
  /** Proposals of this node (as GM) not committed yet, by requestId. */
  private readonly inflight = new Map<string, Promise<number>>();

  constructor(private readonly deps: ForwarderDeps) {
    this.retryMs = deps.retryMs ?? 200;
    this.maxWaitMs = deps.maxWaitMs ?? 5000;
    this.rpcTimeoutMs = deps.rpcTimeoutMs ?? 500;
  }

  async submit(cmd: ProposedEntry): Promise<ClientAck> {
    const deadline = this.deps.clock.now() + this.maxWaitMs;
    let leaderHint: NodeId | null = this.deps.actionLog.roleInfo().leaderId;
    for (;;) {
      const attempt = await this.attempt(cmd, leaderHint);
      if ('offset' in attempt) return this.ackAfterApply(cmd, attempt.offset, deadline);
      if ('fail' in attempt) return { ok: false, reason: attempt.fail };
      if (this.deps.clock.now() + this.retryMs > deadline) return { ok: false, reason: 'TIMEOUT' };
      await this.deps.clock.sleep(this.retryMs);
      leaderHint = attempt.leaderId ?? (await this.whoIsGM(deadline));
    }
  }

  private async attempt(cmd: ProposedEntry, leaderHint: NodeId | null): Promise<Attempt> {
    const info = this.deps.actionLog.roleInfo();
    if (info.role === 'GM') {
      if (!info.ready) return { retry: true, leaderId: this.deps.selfId };
      try {
        return { offset: await this.proposeOnce(cmd) };
      } catch (err) {
        if (err instanceof NotLeaderError) return { retry: true, leaderId: err.leaderId };
        throw err;
      }
    }
    const leader = leaderHint !== this.deps.selfId ? leaderHint ?? info.leaderId : info.leaderId;
    if (leader === null || leader === this.deps.selfId) return { retry: true, leaderId: null };
    const reply = await this.deps.forward.forward(leader, cmd, this.rpcTimeoutMs);
    if (reply.ok && reply.offset !== undefined) return { offset: reply.offset };
    if (reply.reason?.startsWith('REJECTED:')) return { fail: reply.reason.slice('REJECTED:'.length) };
    return { retry: true, leaderId: reply.leaderId !== leader ? reply.leaderId ?? null : null };
  }

  /**
   * The GM side of exactly-once for commands entering at this node (docs/07 §7.11): a requestId already processed
   * returns its old offset, one still being proposed waits for that same proposal; only a new one is appended.
   * (Commands forwarded from other nodes get the same check in the core's ForwardHandler.)
   */
  private async proposeOnce(cmd: ProposedEntry): Promise<number> {
    const id = cmd.requestId;
    if (id === undefined) return (await this.deps.actionLog.propose(cmd)).offset;
    const done = this.deps.resultOf(id);
    if (done) return done.offset;
    let pending = this.inflight.get(id);
    if (!pending) {
      pending = this.deps.actionLog.propose(cmd).then((r) => r.offset);
      this.inflight.set(id, pending);
      const forget = () => this.inflight.delete(id);
      pending.then(forget, forget);
    }
    return pending;
  }

  /** Asks peers one by one, never past the overall deadline (ADR-05: the client waits at most maxWaitMs). */
  private async whoIsGM(deadline: number): Promise<NodeId | null> {
    for (const peer of this.deps.peers) {
      const left = deadline - this.deps.clock.now();
      if (left <= 0) return null;
      const reply = await this.deps.forward.whoIsGM(peer, Math.min(this.rpcTimeoutMs, left));
      if (reply && reply.leaderId !== null) return reply.leaderId;
    }
    return null;
  }

  /**
   * Committed at `offset`: answer only once THIS node applied it (FR-M8-05). If this node cannot catch up before
   * the deadline (isolated, lagging) the client gets TIMEOUT and retries with the same requestId — never a false OK.
   */
  private async ackAfterApply(cmd: ProposedEntry, offset: number, deadline: number): Promise<ClientAck> {
    const applied = await this.deps.applied.waitUntil(offset, Math.max(deadline - this.deps.clock.now(), 0), this.deps.clock);
    if (!applied) return { ok: false, offset, reason: 'TIMEOUT' };
    if (cmd.requestId === undefined) return { ok: true, offset };
    const result = this.deps.resultOf(cmd.requestId);
    if (!result) return { ok: false, offset, reason: 'NO_RESULT' };
    return result.ok ? { ok: true, offset: result.offset } : { ok: false, offset: result.offset, reason: result.reason };
  }
}
