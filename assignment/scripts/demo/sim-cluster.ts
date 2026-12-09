/**
 * DEMO ONLY: a 5-node cluster simulated in one process, so the web UI can be demoed before the real Raft core
 * (startCore, QB-07/QB-08) exists. Every node runs the REAL game + gateway + admin (createApp, ports from
 * config/cluster.local.json); only the replication core is replaced by a simple model:
 *   - one committed log shared by the cluster; an entry commits once the GM reaches a majority (3/5) of live,
 *     reachable, unpaused nodes; nodes that cannot hear the GM fall behind and catch up when they can again;
 *   - the GM steps down when it dies or loses the majority (check-quorum, 1.5 s); after a random 1.5–3 s the most
 *     up-to-date node of a connected majority becomes GM of term + 1 and commits a NoOp before it is ready;
 *   - partition / pause / drop / delay come from each node's real FaultInjector (set through the HTTP admin);
 *   - kill closes the node's ports; restart reloads its in-memory "disk" (last snapshot + entries it had).
 * Not a Raft implementation: no RequestVote, no log conflicts. Use the real cluster when the core is ready.
 */
import pino from 'pino';
import { createApp, type WolfApp } from '../../src/bootstrap/app';
import type { Core } from '../../src/bootstrap/core';
import { type LogEntry, NotLeaderError, type ProposedEntry, type ProposeResult } from '../../src/shared/ports/action-log.port';
import type { ForwardPort } from '../../src/shared/ports/forward.port';
import type { SnapshotData } from '../../src/shared/ports/hooks.port';
import type { NodeStatus } from '../../src/shared/types/status';
import { FaultInjector } from '../../src/transport/fault-injector';
import { SimLog } from './sim-log';

const QUORUM = 3;
const CHECK_QUORUM_MS = 1500;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const electionDelay = () => 1500 + Math.random() * 1500;

interface SimNode {
  id: number;
  alive: boolean;
  faults: FaultInjector;
  log: SimLog | null;
  app: WolfApp | null;
  /** "Disk": last snapshot and how many committed entries this node had when it died. */
  snapshot: SnapshotData | null;
  persisted: number;
}

export interface SimOptions {
  ids: number[];
  configPath: string;
  deadlines?: { NIGHT: number; DAY: number };
}

export class SimCluster {
  readonly entries: LogEntry[] = [];
  private readonly nodes = new Map<number, SimNode>();
  private term = 0;
  private gmId: number | null = null;
  private gmReady = false;
  private lamport = 0;
  private leaderlessSince = Date.now();
  private nextElection = electionDelay();
  private noQuorumSince: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly logger = pino({ level: process.env.LOG_LEVEL ?? 'warn' });

  constructor(private readonly opts: SimOptions) {
    for (const id of opts.ids) this.nodes.set(id, { id, alive: false, faults: new FaultInjector({ selfId: id }), log: null, app: null, snapshot: null, persisted: 0 });
  }

  async startAll(): Promise<void> {
    for (const id of this.opts.ids) await this.start(id);
    this.timer = setInterval(() => this.tick(), 200);
  }

  async stopAll(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const id of this.opts.ids) await this.kill(id);
  }

  list(): { id: number; alive: boolean }[] {
    return [...this.nodes.values()].map((n) => ({ id: n.id, alive: n.alive }));
  }

  async start(id: number): Promise<void> {
    const n = this.node(id);
    if (n.alive || n.app) return;
    n.faults = new FaultInjector({ selfId: id }); // a new process starts without fault rules
    const startAt = n.snapshot?.lastIncludedOffset ?? 0;
    const log = new SimLog(this, id, startAt);
    const app = createApp(id, { configPath: this.opts.configPath, deadlines: this.opts.deadlines, logger: this.logger, exit: () => void this.kill(id) });
    n.app = app;
    n.log = log;
    const core: Core = {
      actionLog: log,
      snapshots: { save: async (s) => void (n.snapshot = s), load: async () => n.snapshot },
      faults: { rules: () => n.faults.rules(), setDrop: (p) => n.faults.setDrop(p), setDelay: (m) => n.faults.setDelay(m), partition: (r) => n.faults.partition(r), pause: (s) => n.faults.pause(s), heal: () => n.faults.heal(), decide: (f, t) => n.faults.decide(f, t) },
      forward: this.forwardPort(id),
      peers: this.opts.ids.filter((p) => p !== id),
      status: () => this.status(id),
      stop: async () => undefined,
    };
    await app.attach(core);
    log.catchUp(this.entries, n.persisted); // replay the local log
    n.alive = true;
    this.refreshRoles();
    if (this.gmId !== null && this.connected(id, this.gmId)) log.catchUp(this.entries);
  }

  async kill(id: number): Promise<void> {
    const n = this.node(id);
    if (!n.app) return;
    n.alive = false;
    n.persisted = n.log?.lastApplied() ?? n.persisted;
    const app = n.app;
    n.app = null;
    n.log = null;
    if (this.gmId === id) this.stepDown();
    await app.stop();
  }

  async propose(from: number, entry: ProposedEntry): Promise<ProposeResult> {
    await Promise.resolve(); // never deliver inside the caller's stack
    const n = this.node(from);
    const notLeader = () => new NotLeaderError(this.gmId === from ? null : this.gmId, 'NOT_LEADER');
    if (!n.alive || this.gmId !== from) throw notLeader();
    if (!this.gmReady) throw new NotLeaderError(from, 'NOT_READY');
    const done = entry.requestId ? n.app?.hooks.lookupProcessed(entry.requestId) : undefined;
    if (done) return { offset: done.offset, term: this.entries[done.offset - 1].term };
    const delay = n.faults.rules().delayMs;
    if (delay > 0) await sleep(delay);
    const deadline = Date.now() + 10_000;
    while (this.group(from).length < QUORUM) {
      if (this.gmId !== from || Date.now() > deadline) throw notLeader();
      await sleep(200);
    }
    if (this.gmId !== from) throw notLeader();
    return this.append(entry);
  }

  private append(entry: ProposedEntry): ProposeResult {
    const e: LogEntry = { ...entry, term: this.term, offset: this.entries.length + 1, lamport: ++this.lamport };
    this.entries.push(e);
    this.syncGroup();
    return { offset: e.offset, term: e.term };
  }

  private forwardPort(from: number): ForwardPort {
    return {
      forward: async (to, cmd, timeoutMs) => {
        if (!this.connected(from, to) || this.dropped(from, to)) {
          await sleep(timeoutMs);
          return { ok: false, reason: 'TIMEOUT' };
        }
        const target = this.node(to).log;
        if (!target) return { ok: false, reason: 'TIMEOUT' };
        const timeout = sleep(timeoutMs).then(() => ({ ok: false as const, reason: 'TIMEOUT' as const }));
        const call = target.propose(cmd).then(
          (r) => ({ ok: true, offset: r.offset }),
          (err) => (err instanceof NotLeaderError ? { ok: false, reason: err.reason, leaderId: err.leaderId } : { ok: false, reason: 'TIMEOUT' as const }),
        );
        return Promise.race([call, timeout]);
      },
      whoIsGM: async (ask, timeoutMs) => {
        const log = this.node(ask).log;
        if (!log || !this.connected(from, ask)) {
          await sleep(timeoutMs);
          return null;
        }
        const r = log.roleInfo();
        return { leaderId: r.leaderId, term: r.term };
      },
    };
  }

  status(id: number): NodeStatus {
    const n = this.node(id);
    const r = n.log?.roleInfo() ?? { role: 'BACKUP' as const, term: this.term, leaderId: null, ready: false };
    const applied = n.log?.lastApplied() ?? n.persisted;
    return {
      nodeId: id, role: r.role, term: r.term, leaderId: r.leaderId, ready: r.ready,
      lastOffset: applied, commitOffset: applied, lastApplied: applied,
      stateHash: n.app?.hooks.stateHash() ?? '',
      lamport: this.entries[applied - 1]?.lamport ?? 0,
      peers: this.opts.ids.filter((p) => p !== id).map((p) => ({ nodeId: p, status: this.connected(id, p) ? 'alive' : 'suspected', lastHeardMs: this.connected(id, p) ? 0 : 5000 })),
    };
  }

  /** Election and check-quorum loop. */
  private tick(): void {
    const now = Date.now();
    if (this.gmId !== null) {
      const healthy = this.node(this.gmId).alive && this.group(this.gmId).length >= QUORUM;
      if (healthy) this.noQuorumSince = null;
      else if (this.noQuorumSince === null) this.noQuorumSince = now;
      else if (now - this.noQuorumSince > CHECK_QUORUM_MS) this.stepDown();
    }
    if (this.gmId === null && now - this.leaderlessSince > this.nextElection) {
      const winner = this.candidates().sort((a, b) => b.delivered - a.delivered || Math.random() - 0.5)[0];
      if (winner) this.elect(winner.id);
      else {
        this.leaderlessSince = now;
        this.nextElection = electionDelay();
      }
    }
    this.refreshRoles();
    this.syncGroup();
  }

  private candidates(): { id: number; delivered: number }[] {
    return this.opts.ids
      .filter((id) => this.node(id).alive && this.group(id).length >= QUORUM)
      .map((id) => ({ id, delivered: this.node(id).log!.lastApplied() }));
  }

  private elect(id: number): void {
    this.term += 1;
    this.gmId = id;
    this.gmReady = false;
    this.noQuorumSince = null;
    this.refreshRoles();
    this.append({ type: 'NoOp', payload: {} });
    this.gmReady = true;
    this.refreshRoles();
    this.logger.warn({ gm: id, term: this.term }, 'sim: new GM');
  }

  private stepDown(): void {
    this.gmId = null;
    this.gmReady = false;
    this.noQuorumSince = null;
    this.leaderlessSince = Date.now();
    this.nextElection = electionDelay();
    this.refreshRoles();
  }

  private refreshRoles(): void {
    for (const n of this.nodes.values()) {
      if (!n.alive || !n.log) continue;
      if (n.id === this.gmId) n.log.setRole({ role: 'GM', term: this.term, leaderId: n.id, ready: this.gmReady });
      else if (this.gmId !== null && this.connected(n.id, this.gmId)) n.log.setRole({ role: 'BACKUP', term: this.term, leaderId: this.gmId, ready: false });
      else n.log.setRole({ role: 'CANDIDATE', term: this.term + 1, leaderId: null, ready: false });
    }
  }

  private syncGroup(): void {
    if (this.gmId === null) return;
    for (const id of this.group(this.gmId)) this.node(id).log?.catchUp(this.entries);
  }

  /** Live nodes `id` can talk to, itself included. */
  private group(id: number): number[] {
    return this.opts.ids.filter((p) => this.connected(id, p));
  }

  private connected(a: number, b: number): boolean {
    const na = this.node(a);
    const nb = this.node(b);
    if (!na.alive || !nb.alive || this.paused(na) || this.paused(nb)) return false;
    if (a === b) return true;
    const ra = na.faults.rules().reachable;
    const rb = nb.faults.rules().reachable;
    return (!ra || ra.has(b)) && (!rb || rb.has(a));
  }

  private paused(n: SimNode): boolean {
    return n.faults.rules().pausedUntil > Date.now();
  }

  private dropped(a: number, b: number): boolean {
    const pct = Math.max(this.node(a).faults.rules().dropPct, this.node(b).faults.rules().dropPct);
    return Math.random() * 100 < pct;
  }

  private node(id: number): SimNode {
    const n = this.nodes.get(id);
    if (!n) throw new RangeError(`unknown node ${id}`);
    return n;
  }
}
