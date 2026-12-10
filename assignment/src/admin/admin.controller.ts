/**
 * HTTP admin (docs/08 §8.3, FR-M9-01…04). Owner: Kras (KR-08a).
 * Talks only to contracts in src/shared (FaultInjectorPort, NodeStatus, LogEntry); the composition root wires the rest.
 */
import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import type { LogEntry } from '../shared/ports/action-log.port';
import type { FaultInjectorPort } from '../shared/ports/fault-injector.port';
import { ENTRY_TYPES } from '../shared/types/entries';
import type { NodeStatus } from '../shared/types/status';

export const ADMIN_DEPS = Symbol('ADMIN_DEPS');
export const KILL_DELAY_MS = 50;

export interface AdminDeps {
  status(): NodeStatus;
  faults: FaultInjectorPort;
  /** Committed entries with offset ≥ from, in offset order. */
  log(from: number): LogEntry[];
  /** Arms (or with null, disarms) "die right after this node, as GM, appends an entry of this type". */
  killAfter(entryType: string | null): void;
  exit(code: number): void;
  setTimeout(fn: () => void, ms: number): unknown;
}

/** One line of GET /log, the shape LogMerger reads. */
export interface AdminLogLine {
  nodeId: number;
  lamport: number;
  offset: number;
  term: number;
  type: string;
  requestId?: string;
  clientId?: string;
  payload?: unknown;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

function need<T>(ok: boolean, value: T, msg: string): T {
  if (!ok) throw new BadRequestException(msg);
  return value;
}

@Controller()
export class AdminController {
  constructor(@Inject(ADMIN_DEPS) private readonly deps: AdminDeps) {}

  @Get('status')
  status(): NodeStatus {
    return this.deps.status();
  }

  @Get('log')
  log(@Query('from') from?: string): { entries: AdminLogLine[] } {
    const start = from === undefined || from === '' ? 0 : Number(from);
    need(Number.isInteger(start) && start >= 0, 0, 'from must be a non-negative integer');
    const { nodeId } = this.deps.status();
    const entries = this.deps.log(start).map((e) => ({
      nodeId,
      lamport: e.lamport ?? 0,
      offset: e.offset,
      term: e.term,
      type: e.type,
      ...(e.requestId !== undefined ? { requestId: e.requestId } : {}),
      ...(e.clientId !== undefined ? { clientId: e.clientId } : {}),
      payload: e.payload,
    }));
    return { entries };
  }

  @Post('fault/kill')
  @HttpCode(200)
  kill(): { ok: true } {
    this.deps.setTimeout(() => this.deps.exit(1), KILL_DELAY_MS);
    return { ok: true };
  }

  @Post('fault/kill-after')
  @HttpCode(200)
  killAfter(@Body() body: { entryType?: unknown }): { ok: true; entryType: string } {
    const t = body?.entryType;
    this.deps.killAfter(need(typeof t === 'string' && (ENTRY_TYPES as readonly string[]).includes(t), t as string, `entryType must be one of ${ENTRY_TYPES.join(', ')}`));
    return { ok: true, entryType: t as string };
  }

  @Post('fault/pause')
  @HttpCode(200)
  pause(@Body() body: { seconds?: unknown }) {
    const s = body?.seconds;
    this.deps.faults.pause(need(typeof s === 'number' && s > 0 && s <= 3600, s as number, 'seconds must be in (0, 3600]'));
    return this.rules();
  }

  @Post('fault/drop')
  @HttpCode(200)
  drop(@Body() body: { pct?: unknown }) {
    const p = body?.pct;
    this.deps.faults.setDrop(need(typeof p === 'number' && p >= 0 && p <= 100, p as number, 'pct must be in [0, 100]'));
    return this.rules();
  }

  @Post('fault/delay')
  @HttpCode(200)
  delay(@Body() body: { ms?: unknown }) {
    const ms = body?.ms;
    this.deps.faults.setDelay(need(isInt(ms) && ms >= 0 && ms <= 60_000, ms as number, 'ms must be an integer in [0, 60000]'));
    return this.rules();
  }

  @Post('fault/partition')
  @HttpCode(200)
  partition(@Body() body: { reachable?: unknown }) {
    const r = body?.reachable;
    const ok = Array.isArray(r) && r.every((n) => isInt(n) && n > 0);
    this.deps.faults.partition(need(ok, r as number[], 'reachable must be an array of node ids'));
    return this.rules();
  }

  @Post('fault/heal')
  @HttpCode(200)
  heal() {
    this.deps.faults.heal();
    this.deps.killAfter(null);
    return this.rules();
  }

  private rules() {
    const r = this.deps.faults.rules();
    return { ok: true, dropPct: r.dropPct, delayMs: r.delayMs, reachable: r.reachable ? [...r.reachable].sort((a, b) => a - b) : null, pausedUntil: r.pausedUntil };
  }
}
