/**
 * Runs a room of seeded bots until GameEnded (KR-09a). Owner: Kras. Shared by scripts/bots.ts and scripts/measure.ts.
 * Bots join one after another (bot i starts on node i mod the number of nodes), the host bot starts the game if asked, and on every
 * PhaseStarted each living bot waits a seeded 200–1500 ms and then does one allowed action.
 */
import { createSeededRng } from '../src/transport/fault-injector';
import { Bot, type BotOptions } from './bot';
import type { WireEvent } from './client-session';

export interface GameOptions {
  urls: string[];
  count: number;
  seed: number;
  retryPct: number;
  /** The host bot starts the game once every bot has joined (needs ≥ 5 players in the room). */
  start: boolean;
  namePrefix?: string;
  /** Default true: each living bot acts on every PhaseStarted. false: the caller drives the bots. */
  autoAct?: boolean;
  timeoutMs?: number;
  onAck?: BotOptions['onAck'];
  onEvent?: (bot: Bot, e: WireEvent) => void;
  log?: (msg: string) => void;
}

export interface GameResult {
  bots: Bot[];
  winner: string | null;
  ended: boolean;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function urlsFrom(arg: string | undefined): string[] {
  const list = arg ?? process.env.WOLFNET_NODES ?? [1, 2, 3, 4, 5].map((i) => `http://localhost:300${i}`).join(',');
  return list.split(',').map((u) => `${u.trim().replace(/\/game$/, '')}/game`);
}

export async function playGame(o: GameOptions): Promise<GameResult> {
  const prefix = o.namePrefix ?? 'Bot';
  let winner: string | null = null;
  const bots: Bot[] = [];
  for (let i = 0; i < o.count; i++) {
    const rng = createSeededRng(o.seed * 1009 + i);
    const bot = new Bot({
      name: `${prefix}${i + 1}`,
      urls: o.urls,
      startNode: i,
      rng,
      retryPct: o.retryPct,
      onAck: o.onAck,
      log: o.log,
      onEvent: (b, e) => {
        o.onEvent?.(b, e);
        if (e.name === 'GameEnded') winner = (e.data as { winner: string }).winner;
        if (e.name === 'PhaseStarted' && o.autoAct !== false) {
          const delay = 200 + Math.floor(rng() * 1300);
          setTimeout(() => void b.act().catch((err: unknown) => o.log?.(`${b.name}: ${String(err)}`)), delay);
        }
      },
    });
    bots.push(bot);
  }
  for (const b of bots) {
    await b.connect();
    const ack = await b.join();
    // One game per cluster lifetime: GAME_STARTED / ROOM_FULL means this room is done, so stop instead of waiting.
    if (!ack?.ok) {
      bots.forEach((x) => x.close());
      throw new Error(`${b.name} could not join: ${String(ack?.reason ?? 'no ack')} (restart the cluster for a new game)`);
    }
  }
  if (o.start) {
    for (const b of bots) await b.refresh();
    const host = bots.find((b) => b.view && b.view.hostId === b.playerId);
    if (!host) o.log?.('no bot is the host: waiting for a human host to start');
    else {
      const ack = await host.start();
      o.log?.(`${host.name} start → ${JSON.stringify(ack)}`);
      if (!ack?.ok) {
        bots.forEach((x) => x.close());
        throw new Error(`start refused: ${String(ack?.reason ?? 'no ack')} (a game needs at least 5 players)`);
      }
    }
  }
  const deadline = Date.now() + (o.timeoutMs ?? 15 * 60_000);
  while (Date.now() < deadline && !bots.every((b) => b.ended)) await sleep(250);
  return { bots, winner, ended: bots.every((b) => b.ended) };
}
