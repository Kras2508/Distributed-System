/**
 * One seeded bot player (KR-09a): the same client protocol as the CLI (ClientSession), plus random but allowed
 * actions. Owner: Kras. Used by scripts/bots.ts (demo) and scripts/measure.ts (CH-04, CH-05, CON-04, CON-05).
 *  - every choice (delay, target, duplicate retry) comes from the bot's own seeded rng; the network still decides the
 *    order of events, so the same seed gives the same kind of run, not an identical one;
 *  - with probability `retryPct` a bot resends a command it already got an ack for, with the SAME requestId
 *    (the network-level duplicate of NFR-CON-02); the cluster must answer with the same offset and log it once;
 *  - on disconnect or ack timeout it moves to the next node, sends Resume and resends the pending command.
 */
import { io, type Socket } from 'socket.io-client';
import { ClientSession, type SessionStore, TransientAckError, type Transport, type WireEvent } from './client-session';

export interface BotOptions {
  name: string;
  urls: string[];
  /** Index in `urls` of the first node to connect to. */
  startNode: number;
  rng: () => number;
  /** 0..1: chance to resend an acked command with the same requestId. */
  retryPct: number;
  ackTimeoutMs?: number;
  /** Called once per command attempt that got an ack: latency from send to ack. */
  onAck?: (event: string, ms: number, ack: Record<string, unknown>, duplicate: boolean) => void;
  onEvent?: (bot: Bot, e: WireEvent) => void;
  log?: (msg: string) => void;
}

interface ViewPlayer {
  playerId: string;
  name: string;
  alive: boolean;
}

export interface BotView {
  phase: string;
  round: number;
  phaseClosed: boolean;
  hostId: string | null;
  winner: string | null;
  players: ViewPlayer[];
  you: { playerId: string; role: string | null };
}

const memoryStore = (): SessionStore => {
  const m = new Map<string, string>();
  return { load: (n) => (m.has(n) ? JSON.parse(m.get(n)!) : null), save: (s) => void m.set(s.name, JSON.stringify(s)) };
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const NIGHT_VERB: Record<string, string> = { WOLF: 'kill', GUARD: 'protect', SEER: 'inspect' };

export class Bot {
  readonly session: ClientSession;
  view: BotView | null = null;
  wolves: string[] = [];
  ended = false;
  duplicatesSent = 0;
  private lastProtected: string | null = null;
  private socket: Socket | null = null;
  private nodeIdx: number;
  private busy = false;
  private readonly transport: Transport;

  constructor(private readonly o: BotOptions) {
    this.nodeIdx = o.startNode % o.urls.length;
    this.session = new ClientSession(o.name, memoryStore(), () => `${o.name}-${Math.floor(o.rng() * 2 ** 48).toString(36)}`);
    this.transport = {
      request: (event, payload) =>
        new Promise((resolve, reject) => {
          const s = this.socket;
          if (!s?.connected) return reject(new Error('not connected'));
          s.timeout(o.ackTimeoutMs ?? 7000).emit(event, payload, (err: Error | null, ack: Record<string, unknown>) => (err ? reject(err) : resolve(ack)));
        }),
    };
  }

  get name(): string {
    return this.o.name;
  }

  get playerId(): string | undefined {
    return this.session.s.playerId;
  }

  get node(): string {
    return this.o.urls[this.nodeIdx];
  }

  /** Connects (moving to the next node on failure), then Resumes if already joined. */
  async connect(): Promise<void> {
    for (let attempt = 0; attempt < this.o.urls.length * 4; attempt++) {
      const url = this.o.urls[this.nodeIdx];
      const ok = await this.open(url);
      if (ok) {
        const r = await this.session.resume(this.transport).catch(() => ({ ok: false, missed: [] as WireEvent[] }));
        if (r.ok) {
          r.missed.forEach((e) => this.handle(e));
          return;
        }
      }
      this.nodeIdx = (this.nodeIdx + 1) % this.o.urls.length;
      await sleep(300);
    }
    throw new Error(`${this.o.name}: no node reachable`);
  }

  async join(): Promise<Record<string, unknown> | null> {
    return this.run(`join ${this.o.name}`);
  }

  async start(): Promise<Record<string, unknown> | null> {
    return this.run('start');
  }

  /** Fetches the player's view (public state + own role). */
  async refresh(): Promise<BotView | null> {
    if (!this.session.joined) return null;
    const v = await this.transport.request('state', this.session.auth()).catch(() => null);
    if (v?.ok) this.view = v as unknown as BotView;
    return this.view;
  }

  /** One random allowed action for the current phase (night role action or day vote), or nothing. */
  async act(): Promise<void> {
    const v = await this.refresh();
    const me = v?.players.find((p) => p.playerId === this.playerId);
    if (!v || !me?.alive || v.phaseClosed) return;
    const others = v.players.filter((p) => p.alive && p.playerId !== this.playerId);
    if (v.phase === 'NIGHT') {
      const verb = v.you.role ? NIGHT_VERB[v.you.role] : undefined;
      if (!verb) return;
      const pool =
        verb === 'kill' ? others.filter((p) => !this.wolves.includes(p.playerId))
        : verb === 'protect' ? v.players.filter((p) => p.alive && p.playerId !== this.lastProtected) // SAME_PROTECT_TWICE
        : others;
      const t = this.pick(pool);
      if (!t) return;
      const ack = await this.run(`${verb} ${t.name}`);
      if (verb === 'protect' && ack?.ok) this.lastProtected = t.playerId;
    } else if (v.phase === 'DAY') {
      const t = this.pick(others);
      if (t) await this.run(`vote ${t.name}`);
    }
  }

  /** Sends one raw castVote (used by the latency test: every write goes through the full log path). */
  async vote(targetName: string): Promise<Record<string, unknown> | null> {
    return this.run(`vote ${targetName}`);
  }

  /** Sends one raw night action (the latency test uses it as a rule-rejected but fully replicated write). */
  async nightAction(verb: 'kill' | 'protect' | 'inspect', targetName: string): Promise<Record<string, unknown> | null> {
    return this.run(`${verb} ${targetName}`);
  }

  close(): void {
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
  }

  // -------------------------------------------------------------------------------------------------------------

  /** Queues a command line and sends it until a final ack (switching node on transient failures). */
  private async run(line: string): Promise<Record<string, unknown> | null> {
    while (this.busy) await sleep(20);
    this.busy = true;
    try {
      const r = this.session.command(line, (n) => this.view?.players.find((p) => p.name === n)?.playerId ?? null);
      if (typeof r === 'string') {
        this.o.log?.(`${this.o.name}: ${r}`);
        return null;
      }
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const pending = this.session.s.pending!;
        const t0 = Date.now();
        try {
          const ack = await this.session.flush(this.transport);
          if (!ack) return null;
          this.o.onAck?.(pending.event, Date.now() - t0, ack, false);
          if (!ack.ok) this.o.log?.(`${this.o.name} (${this.view?.you.role ?? '?'}): "${line}" rejected ${String(ack.reason)}`);
          if (this.o.rng() < this.o.retryPct) await this.resend(pending);
          return ack;
        } catch (err) {
          this.o.log?.(`${this.o.name}: ${err instanceof TransientAckError ? err.reason : (err as Error).message} on ${this.node}, switching node`);
          // A dropped socket already moved nodeIdx (disconnect handler); only skip ahead when the node is still up.
          if (this.socket?.connected) this.nodeIdx = (this.nodeIdx + 1) % this.o.urls.length;
          await this.connect().catch(() => sleep(500));
        }
      }
      this.o.log?.(`${this.o.name}: gave up on "${line}"`);
      return null;
    } finally {
      this.busy = false;
    }
  }

  /** The duplicate of CH-05: the same request (same requestId) again, as if the first ack was lost. */
  private async resend(p: { event: string; payload: Record<string, unknown> }): Promise<void> {
    const t0 = Date.now();
    const ack = await this.transport.request(p.event, p.payload).catch(() => null);
    this.duplicatesSent += 1;
    if (ack) this.o.onAck?.(p.event, Date.now() - t0, ack, true);
  }

  private open(url: string): Promise<boolean> {
    this.close();
    return new Promise((resolve) => {
      const s = io(url, { transports: ['websocket'], reconnection: false, timeout: 2000, forceNew: true });
      this.socket = s;
      s.on('event', (e: WireEvent) => this.handle(e));
      s.on('disconnect', () => {
        if (s !== this.socket || this.ended) return;
        // Even a dead player follows the game to GameEnded: move to the next node and Resume.
        this.o.log?.(`${this.o.name}: lost ${url}, moving to the next node`);
        this.nodeIdx = (this.nodeIdx + 1) % this.o.urls.length;
        setTimeout(() => void (this.busy ? undefined : this.connect().catch(() => undefined)), 200);
      });
      s.once('connect', () => resolve(true));
      s.once('connect_error', () => resolve(false));
    });
  }

  private handle(e: WireEvent): void {
    if (!this.session.accept(e)) return;
    if (e.name === 'WolfTeam') this.wolves = (e.data as { wolves: string[] }).wolves;
    if (e.name === 'GameEnded') this.ended = true;
    this.o.onEvent?.(this, e);
  }

  private pick<T>(xs: T[]): T | undefined {
    return xs.length ? xs[Math.floor(this.o.rng() * xs.length)] : undefined;
  }
}
