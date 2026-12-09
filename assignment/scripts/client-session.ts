/**
 * Client-side session for the WolfNet CLI (KR-04d, KR-06c). Owner: Kras.
 * Keeps playerId/token/lastOffset/clientSeq and the one unacked command (pendingUnacked) so the CLI can switch to the next
 * node, Resume, and resend the pending command with the SAME requestId (docs/08 §8.2, ADR-05/06).
 */
import { randomUUID } from 'node:crypto';

export interface SavedSession {
  name: string;
  playerId?: string;
  token?: string;
  lastOffset: number;
  clientSeq: number;
  pending?: { event: string; payload: Record<string, unknown> };
}

export interface SessionStore {
  load(name: string): SavedSession | null;
  save(s: SavedSession): void;
}

export interface Transport {
  /** Emits and resolves with the ack, or rejects on timeout/disconnect. */
  request(event: string, payload: unknown): Promise<Record<string, unknown>>;
}

export interface WireEvent {
  offset: number;
  topic: string;
  name: string;
  data: unknown;
}

const NIGHT_KINDS = new Set(['kill', 'protect', 'inspect']);

/** Ack reasons that say "not decided yet" (no GM in time, node not ready): the command must be resent, same requestId. */
export const TRANSIENT_REASONS: ReadonlySet<string> = new Set(['TIMEOUT', 'NOT_LEADER', 'NOT_READY', 'NO_RESULT']);

export class TransientAckError extends Error {
  constructor(readonly reason: string) {
    super(`transient ${reason}`);
  }
}

export class ClientSession {
  readonly s: SavedSession;
  /** Events already accepted at lastOffset in this process; null = lastOffset came from disk (fully seen). */
  private seenAtLast: Set<string> | null = null;

  constructor(name: string, private readonly store: SessionStore, private readonly newId: () => string = randomUUID) {
    this.s = store.load(name) ?? { name, lastOffset: 0, clientSeq: 0 };
  }

  get joined(): boolean {
    return Boolean(this.s.playerId && this.s.token);
  }

  /**
   * Records a pushed event; returns false for one already seen (duplicate after Resume). ClusterStatus has offset -1.
   * One entry can produce several events with the SAME offset (GameStarted → RoleAssigned + WolfTeam, NightResolved →
   * NightResult + SeerResult), so an event at lastOffset is new unless that topic/name was already seen at that offset.
   * A lastOffset loaded from disk counts as fully seen (Resume only sends events with offset > lastOffset).
   */
  accept(e: WireEvent): boolean {
    if (e.offset < 0) return true;
    const key = `${e.topic}/${e.name}`;
    if (e.offset < this.s.lastOffset) return false;
    if (e.offset === this.s.lastOffset) {
      if (!this.seenAtLast || this.seenAtLast.has(key)) return false;
      this.seenAtLast.add(key);
      return true;
    }
    this.s.lastOffset = e.offset;
    this.seenAtLast = new Set([key]);
    this.persist();
    return true;
  }

  /** Builds a command, stores it as pending before sending, so a crash or node switch resends the same requestId. */
  command(line: string, resolveName: (name: string) => string | null): { event: string; payload: Record<string, unknown> } | string {
    const [verb, arg] = line.trim().split(/\s+/, 2);
    if (verb === 'join') {
      if (this.joined) return 'already joined';
      if (!arg) return 'usage: join <name>';
      return this.queue('join', { name: arg }, false);
    }
    if (!this.joined) return 'join first';
    if (verb === 'start') return this.queue('start', {});
    if (NIGHT_KINDS.has(verb) || verb === 'vote') {
      if (!arg) return `usage: ${verb} <name>`;
      const targetId = resolveName(arg);
      if (!targetId) return `unknown player ${arg}`;
      return verb === 'vote' ? this.queue('castVote', { targetId }) : this.queue('nightAction', { kind: verb, targetId });
    }
    return `unknown command ${verb}`;
  }

  /**
   * Sends the pending command (first time or resend). Clears it only on a final ack (ok, or a definite rejection);
   * a transient failure keeps it and throws TransientAckError so the caller switches node and resends.
   */
  async flush(t: Transport): Promise<Record<string, unknown> | null> {
    const p = this.s.pending;
    if (!p) return null;
    const ack = await t.request(p.event, p.payload);
    if (!ack.ok && TRANSIENT_REASONS.has(ack.reason as string)) throw new TransientAckError(ack.reason as string);
    if (p.event === 'join' && ack.ok) {
      this.s.playerId = ack.playerId as string;
      this.s.token = ack.token as string;
    }
    this.s.pending = undefined;
    this.persist();
    return ack;
  }

  /** After (re)connecting: Resume and return the missed events not seen yet. The caller then calls flush() to resend. */
  async resume(t: Transport): Promise<{ ok: boolean; missed: WireEvent[]; reason?: string }> {
    if (!this.joined) return { ok: true, missed: [] };
    const ack = await t.request('resume', { playerId: this.s.playerId, token: this.s.token, lastOffset: this.s.lastOffset });
    if (!ack.ok) return { ok: false, missed: [], reason: ack.reason as string };
    const missed = (ack.missed as WireEvent[]).filter((e) => this.accept(e));
    return { ok: true, missed };
  }

  auth(): Record<string, unknown> {
    return { playerId: this.s.playerId, token: this.s.token };
  }

  private queue(event: string, body: Record<string, unknown>, authed = true) {
    if (this.s.pending) return `still waiting for ${this.s.pending.event}`;
    this.s.clientSeq += 1;
    const payload = { ...(authed ? this.auth() : {}), ...body, requestId: this.newId(), clientSeq: this.s.clientSeq };
    this.s.pending = { event, payload };
    this.persist();
    return this.s.pending;
  }

  private persist(): void {
    this.store.save(this.s);
  }
}
