/**
 * One player in the browser: the same client protocol as scripts/client-session.ts (docs/08 §8.2).
 * Keeps playerId/token/lastOffset/clientSeq and at most one unacked command (`pending`). When the entry node dies or
 * an ack times out it moves to the next node, sends Resume, then resends the pending command with the SAME requestId.
 * Transient acks (TIMEOUT, NOT_LEADER, NOT_READY, NO_RESULT) keep the command pending and resend it.
 */
import { io, type Socket } from 'socket.io-client';
import { NODE_IDS, wsUrl } from './api';

export interface WireEvent {
  offset: number;
  topic: string;
  name: string;
  data: Record<string, unknown>;
}

export interface ViewPlayer {
  playerId: string;
  name: string;
  alive: boolean;
  role?: string | null;
}

export interface View {
  phase: 'LOBBY' | 'NIGHT' | 'DAY' | 'ENDED';
  round: number;
  phaseClosed: boolean;
  deadlineMs: number;
  hostId: string | null;
  winner: string | null;
  players: ViewPlayer[];
  you: { playerId: string; role: string | null };
  lastOffset: number;
}

export interface Ack {
  event: string;
  ok: boolean;
  reason?: string;
  offset?: number;
  at: number;
  detail?: string;
}

export interface PlayerSnapshot {
  name: string;
  nodeId: number;
  conn: 'connecting' | 'connected' | 'down';
  autoFailover: boolean;
  playerId?: string;
  token?: string;
  lastOffset: number;
  clientSeq: number;
  pending?: { event: string; payload: Record<string, unknown>; tries: number; detail?: string };
  lastAck?: Ack;
  view?: View;
  events: WireEvent[];
  cluster: 'ok' | 'waiting';
  phaseStartedAt?: number;
  /** Target this player chose in the current phase: `${phase}:${round}` → targetId. */
  choice?: { key: string; targetId: string };
  notes: { at: number; text: string }[];
}

export const TRANSIENT = new Set(['TIMEOUT', 'NOT_LEADER', 'NOT_READY', 'NO_RESULT']);
const ACK_TIMEOUT_MS = 7000;
const MAX_EVENTS = 300;
const PERSISTED: (keyof PlayerSnapshot)[] = ['name', 'nodeId', 'autoFailover', 'playerId', 'token', 'lastOffset', 'clientSeq', 'pending', 'events', 'choice'];

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export class PlayerClient {
  private socket: Socket | null = null;
  private readonly listeners = new Set<() => void>();
  private snap: PlayerSnapshot;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private viewTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  /** Events accepted at lastOffset in this page load; null = lastOffset was restored (fully seen). */
  private seenAtLast: Set<string> | null = null;
  private closed = false;

  constructor(readonly key: string, name: string, nodeId: number) {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<PlayerSnapshot> | null;
    this.snap = { name, nodeId, conn: 'connecting', autoFailover: true, lastOffset: 0, clientSeq: 0, events: [], cluster: 'ok', notes: [], ...saved };
    this.connect(this.snap.nodeId);
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): PlayerSnapshot => this.snap;

  get joined(): boolean {
    return Boolean(this.snap.playerId && this.snap.token);
  }

  // ---- commands -------------------------------------------------------------------------------------------------

  join(): void {
    if (!this.joined) this.send('join', { name: this.snap.name }, false, this.snap.name);
  }

  startGame(): void {
    this.send('start', {});
  }

  night(kind: string, targetId: string, targetName: string): void {
    this.send('nightAction', { kind, targetId }, true, targetName);
  }

  vote(targetId: string, targetName: string): void {
    this.send('castVote', { targetId }, true, targetName);
  }

  /** Moves this client to another entry node (demo: "the client loses its node"). */
  switchNode(nodeId: number): void {
    this.note(`Chuyển sang node ${nodeId} (thủ công)`);
    this.connect(nodeId);
  }

  setAutoFailover(on: boolean): void {
    this.set({ autoFailover: on });
    if (on && this.snap.conn === 'down') this.connect(this.nextNode());
  }

  reconnect(): void {
    this.connect(this.snap.nodeId);
  }

  destroy(): void {
    this.closed = true;
    this.clearTimers();
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    localStorage.removeItem(this.key);
  }

  // ---- connection -----------------------------------------------------------------------------------------------

  private connect(nodeId: number): void {
    if (this.closed) return;
    this.clearTimers();
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.set({ nodeId, conn: 'connecting' });
    const s = io(wsUrl(nodeId), { transports: ['websocket'], reconnection: false, timeout: 2500, forceNew: true });
    this.socket = s;
    s.on('connect', () => void this.onConnected(s));
    s.on('connect_error', () => this.onDown(s, `Không kết nối được node ${nodeId}`));
    s.on('disconnect', () => this.onDown(s, `Mất kết nối node ${nodeId}`));
    s.on('event', (e: WireEvent) => this.onEvent(e));
  }

  private onDown(s: Socket, why: string): void {
    if (s !== this.socket || this.snap.conn === 'down') return;
    this.set({ conn: 'down' });
    this.note(why);
    if (this.snap.autoFailover) this.later(() => this.connect(this.nextNode()), 1000);
  }

  private async onConnected(s: Socket): Promise<void> {
    if (s !== this.socket) return;
    this.set({ conn: 'connected' });
    this.note(`Đã nối node ${this.snap.nodeId}`);
    if (this.joined) {
      const ack = await this.request('resume', { playerId: this.snap.playerId, token: this.snap.token, lastOffset: this.snap.lastOffset }).catch(() => null);
      if (s !== this.socket) return;
      if (!ack?.ok) {
        this.note(`Resume ở node ${this.snap.nodeId} chưa được (${String(ack?.reason ?? 'timeout')}), thử lại sau 1 s`);
        this.later(() => void this.onConnected(s), 1000);
        return;
      }
      const missed = (ack.missed as WireEvent[]).filter((e) => e.offset > this.snap.lastOffset);
      this.note(`Resume OK từ offset ${this.snap.lastOffset}: bù ${missed.length} sự kiện`);
      for (const e of missed) this.onEvent(e);
    }
    this.refreshView();
    void this.flush();
  }

  private nextNode(): number {
    const i = NODE_IDS.indexOf(this.snap.nodeId);
    return NODE_IDS[(i + 1) % NODE_IDS.length];
  }

  private request(event: string, payload: unknown): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const s = this.socket;
      if (!s?.connected) return reject(new Error('not connected'));
      s.timeout(ACK_TIMEOUT_MS).emit(event, payload, (err: Error | null, ack: Record<string, unknown>) => (err ? reject(err) : resolve(ack)));
    });
  }

  // ---- commands with exactly-once retry -------------------------------------------------------------------------

  private send(event: string, body: Record<string, unknown>, authed = true, detail?: string): void {
    if (this.snap.pending) {
      this.note(`Đang chờ ACK của lệnh trước (${this.snap.pending.event}), chưa gửi lệnh mới`);
      return;
    }
    const clientSeq = this.snap.clientSeq + 1;
    const auth = authed ? { playerId: this.snap.playerId, token: this.snap.token } : {};
    const payload = { ...auth, ...body, requestId: `${this.snap.playerId ?? this.snap.name}-${uuid().slice(0, 8)}`, clientSeq };
    this.set({ clientSeq, pending: { event, payload, tries: 0, detail } });
    void this.flush();
  }

  private async flush(): Promise<void> {
    const p = this.snap.pending;
    if (!p || this.flushing || this.snap.conn !== 'connected') return;
    this.flushing = true;
    const s = this.socket;
    try {
      this.set({ pending: { ...p, tries: p.tries + 1 } });
      const ack = await this.request(p.event, p.payload).catch(() => null);
      if (s !== this.socket) return;
      if (!ack) {
        this.note(`Không nhận được ACK cho ${p.event} (requestId ${String(p.payload.requestId)}) → đổi node, gửi lại`);
        this.connect(this.nextNode());
        return;
      }
      const ok = Boolean(ack.ok);
      const reason = ack.reason as string | undefined;
      this.set({ lastAck: { event: p.event, ok, reason, offset: ack.offset as number | undefined, at: Date.now(), detail: p.detail } });
      if (!ok && reason && TRANSIENT.has(reason)) {
        this.later(() => (p.tries >= 2 ? this.connect(this.nextNode()) : void this.flush()), 1000);
        return;
      }
      const done: Partial<PlayerSnapshot> = { pending: undefined };
      if (p.event === 'join' && ok) Object.assign(done, { playerId: ack.playerId, token: ack.token });
      if (ok && (p.event === 'nightAction' || p.event === 'castVote') && this.snap.view) {
        done.choice = { key: `${this.snap.view.phase}:${this.snap.view.round}`, targetId: p.payload.targetId as string };
      }
      this.set(done);
      this.refreshView();
    } finally {
      this.flushing = false;
    }
  }

  // ---- events and view ------------------------------------------------------------------------------------------

  private onEvent(e: WireEvent): void {
    if (e.name === 'ClusterStatus') {
      this.set({ cluster: (e.data.status as 'ok' | 'waiting') ?? 'ok' });
      this.note(e.data.status === 'waiting' ? 'Cụm đang chờ GM mới…' : 'Cụm đã có GM');
      return;
    }
    // One entry can produce several events with the same offset (RoleAssigned + WolfTeam, NightResult + SeerResult):
    // an event at lastOffset is new unless that topic/name was already seen there (same rule as ClientSession.accept).
    if (e.offset < this.snap.lastOffset) return;
    const key = `${e.topic}/${e.name}`;
    if (e.offset === this.snap.lastOffset) {
      if (!this.seenAtLast || this.seenAtLast.has(key)) return;
      this.seenAtLast.add(key);
    } else this.seenAtLast = new Set([key]);
    const patch: Partial<PlayerSnapshot> = { lastOffset: e.offset, events: [...this.snap.events, e].slice(-MAX_EVENTS) };
    if (e.name === 'PhaseStarted') patch.phaseStartedAt = Date.now();
    this.set(patch);
    if (this.viewTimer) clearTimeout(this.viewTimer);
    this.viewTimer = setTimeout(() => this.refreshView(), 120);
  }

  private refreshView(): void {
    if (!this.joined || this.snap.conn !== 'connected') return;
    this.request('state', { playerId: this.snap.playerId, token: this.snap.token })
      .then((v) => {
        if (v.ok) this.set({ view: v as unknown as View });
      })
      .catch(() => undefined);
  }

  // ---- helpers ----------------------------------------------------------------------------------------------------

  private note(text: string): void {
    this.set({ notes: [...this.snap.notes, { at: Date.now(), text }].slice(-50) });
  }

  private later(fn: () => void, ms: number): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      fn();
    }, ms);
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private set(patch: Partial<PlayerSnapshot>): void {
    if (this.closed) return;
    this.snap = { ...this.snap, ...patch };
    const keep = Object.fromEntries(PERSISTED.map((k) => [k, this.snap[k]]));
    localStorage.setItem(this.key, JSON.stringify(keep));
    this.listeners.forEach((fn) => fn());
  }
}
