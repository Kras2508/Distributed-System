/**
 * Fault-tolerance measurements for the report (QB-11, docs/09 NFR, docs/10 CH-*). Owner: Qbao.
 * Each run spawns a FRESH local 5-node cluster (`node dist/src/main.js`, so `npm run build` first) on
 * config/cluster.local.json with its own temp data dirs, kills nodes with SIGKILL (a crash: no FIN/flush), and
 * restarts them by spawning the process again on the same data dir.
 *   npx ts-node scripts/measure-ft.ts smoke [--at-gm]                     elect a GM, one bot joins via a backup (or the GM)
 *   npx ts-node scripts/measure-ft.ts ch01 [--seed 1] [--kills 10]          CH-01 / NFR-AV-01: kill GM → first ACK, p95 ≤ 5 s
 *   npx ts-node scripts/measure-ft.ts ch02 [--seed 1] [--minutes 5] [--ms 250]   CH-02 / NFR-AV-02: 0 extra elections under delay
 *     (the admin delay applies on send AND on receive, so --ms 250 on every node is 500 ms one way)
 *   npx ts-node scripts/measure-ft.ts ch03 [--seed 1]                       CH-03 / NFR-CON-03/04: 2–3 and 3–2 splits
 *   npx ts-node scripts/measure-ft.ts ch06 [--seed 1] [--players 6]         CH-06 / NFR-FT-01: game ends with 2 nodes killed
 *   npx ts-node scripts/measure-ft.ts ch07 [--seed 1] [--entries 50]        CH-07 / NFR-FT-02: restart after 50 entries
 * Results are appended to report/measurements.csv (time,test,seed,metric,value,pass), like scripts/measure.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSeededRng } from '../src/transport/fault-injector';
import { Bot } from './bot';
import { playGame } from './bot-game';

interface Status { nodeId: number; role: string; term: number; ready: boolean; lastApplied: number; commitOffset: number; stateHash: string }

const argv = process.argv.slice(2);
const arg = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const test = argv[0];
const seed = Number(arg('seed', '1'));
const CONFIG = arg('config', 'config/cluster.local.json');
const CSV = 'report/measurements.csv';
const config = JSON.parse(readFileSync(CONFIG, 'utf8')) as { rpcTimeoutMs: number; nodes: { id: number; wsPort: number; adminPort: number }[] };
const IDS = config.nodes.map((n) => n.id);
const urls = config.nodes.map((n) => `http://127.0.0.1:${n.wsPort}/game`); // Socket.IO namespace /game
const adminOf = (id: number) => `http://127.0.0.1:${config.nodes.find((n) => n.id === id)!.adminPort}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const rng = createSeededRng(seed);
let failures = 0;

function record(metric: string, value: number | string | boolean, pass?: boolean): void {
  if (!existsSync(CSV)) appendFileSync(CSV, 'time,test,seed,metric,value,pass\n');
  appendFileSync(CSV, `${new Date().toISOString()},${test},${seed},${metric},${value},${pass === undefined ? '' : pass}\n`);
  if (pass === false) failures += 1;
  console.log(`  ${pass === undefined ? '·' : pass ? '✔' : '✖'} ${metric} = ${value}`);
}

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)];

// ---- local cluster: one OS process per node -------------------------------------------------------------------
const dataRoot = mkdtempSync(join(tmpdir(), `wolfnet-ft-${test}-`));
const procs = new Map<number, ChildProcess>();

function startNode(id: number): void {
  const out = openSync(join(dataRoot, `node-${id}.log`), 'a');
  const child = spawn(process.execPath, ['dist/src/main.js'], {
    env: { ...process.env, NODE_ID: String(id), CLUSTER_CONFIG: CONFIG, DATA_DIR: join(dataRoot, `node-${id}`) },
    stdio: ['ignore', out, out],
  });
  procs.set(id, child);
}

function killNode(id: number): void {
  procs.get(id)?.kill('SIGKILL');
  procs.delete(id);
}

const alive = () => [...procs.keys()];

async function http<T>(url: string, body?: unknown): Promise<T | null> {
  try {
    const init = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(1000) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const statusOf = (id: number) => http<Status>(`${adminOf(id)}/status`);
const statuses = async (ids = alive()) => (await Promise.all(ids.map(statusOf))).filter((s): s is Status => s !== null);
const fault = (id: number, path: string, body: Record<string, unknown> = {}) => http(`${adminOf(id)}/fault/${path}`, body);

async function until<T>(probe: () => Promise<T | null | undefined | false>, timeoutMs: number, everyMs = 50): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await probe();
    if (v) return v;
    await sleep(everyMs);
  }
  return null;
}

/** The ready GM that every live node follows, once all live nodes have applied its commitOffset. */
const settledGm = () =>
  until(async () => {
    const s = await statuses();
    const gms = s.filter((x) => x.role === 'GM' && x.ready);
    if (s.length !== alive().length || gms.length !== 1) return null;
    return s.every((x) => x.lastApplied === gms[0].commitOffset) ? gms[0] : null;
  }, 20_000);

/** Hash check of NFR-CON-04: every live node at the same lastApplied has the same stateHash. */
async function sameHash(label: string): Promise<boolean> {
  const s = await until(async () => {
    const all = await statuses();
    return all.length === alive().length && new Set(all.map((x) => x.lastApplied)).size === 1 ? all : null;
  }, 10_000);
  const ok = s !== null && new Set(s.map((x) => x.stateHash)).size === 1;
  record(`${label}_same_stateHash`, ok ? `yes@${s![0].lastApplied}` : 'no', ok);
  return ok;
}

/** A client on node `via` (never the GM about to die) sends one command; resolves with the ack time, or null. */
async function newClient(name: string, via: number): Promise<Bot> {
  const bot = new Bot({ name, urls, startNode: IDS.indexOf(via), rng, retryPct: 0, ackTimeoutMs: 15_000, log: (m) => console.log(`    ${m}`) });
  await bot.connect();
  return bot;
}

// ---- scenarios -------------------------------------------------------------------------------------------------

/** CH-01 / AV-01: kill the GM `kills` times; time from SIGKILL to the first client ACK, and to a ready new GM. */
async function ch01(): Promise<void> {
  const kills = Number(arg('kills', '10'));
  const acks: number[] = [];
  for (let i = 1; i <= kills; i++) {
    const gm = await settledGm();
    if (!gm) throw new Error('no settled GM');
    const via = alive().filter((id) => id !== gm.nodeId)[i % 4];
    const bot = await newClient(`ch01-${i}`, via);
    const t0 = Date.now();
    killNode(gm.nodeId);
    const ready = until(async () => (await statuses()).find((x) => x.role === 'GM' && x.ready && x.term > gm.term), 15_000).then(
      (s) => (s ? Date.now() - t0 : null),
    );
    const ack = await bot.join(); // ROOM_FULL after 10 players is still a committed ACK
    const ackMs = ack ? Date.now() - t0 : NaN;
    bot.close();
    record(`kill${i}_ack_ms`, ackMs, ack !== null && ackMs <= 5000);
    record(`kill${i}_new_gm_ready_ms`, (await ready) ?? 'none');
    if (ack) acks.push(ackMs);
    startNode(gm.nodeId);
  }
  record('ack_p50_ms', pct(acks, 50));
  record('ack_p95_ms', pct(acks, 95), acks.length === kills && pct(acks, 95) <= 5000);
}

/** CH-02 / AV-02: `ms` of delay on every node for `minutes`; count term increases (target 0). */
async function ch02(): Promise<void> {
  const minutes = Number(arg('minutes', '5'));
  const ms = Number(arg('ms', '250'));
  const gm = await settledGm();
  if (!gm) throw new Error('no settled GM');
  await Promise.all(IDS.map((id) => fault(id, 'delay', { ms })));
  const end = Date.now() + minutes * 60_000;
  let maxTerm = gm.term;
  let probe = 0;
  while (Date.now() < end) {
    await sleep(1000);
    const s = await statuses();
    maxTerm = Math.max(maxTerm, ...s.map((x) => x.term));
    if (++probe % 30 === 0) console.log(`  … ${Math.round((end - Date.now()) / 1000)} s left, term ${maxTerm}`);
  }
  await Promise.all(IDS.map((id) => fault(id, 'heal')));
  record(`delay${ms}_per_node_one_way_ms`, 2 * ms);
  record(`delay${ms}_minutes`, minutes);
  record(`delay${ms}_term_increases`, maxTerm - gm.term, maxTerm === gm.term);
  const bot = await newClient('ch02', IDS[0]);
  const t0 = Date.now();
  const ack = await bot.join();
  bot.close();
  record(`after_heal_ack_ms`, ack ? Date.now() - t0 : 'none', ack !== null);
}

/** Symmetric partition: every node may reach only its own group (what `admin partition` sends). */
const partition = (groups: number[][]) => Promise.all(groups.flatMap((g) => g.map((id) => fault(id, 'partition', { reachable: g }))));

/** CH-03 / CON-03, CON-04: a 2–3 split with the GM on the 2 side, then a 3–2 split with the GM on the 3 side. */
async function ch03(): Promise<void> {
  for (const gmSide of ['minority', 'majority'] as const) {
    const gm = await settledGm();
    if (!gm) throw new Error('no settled GM');
    const others = IDS.filter((id) => id !== gm.nodeId);
    const small = gmSide === 'minority' ? [gm.nodeId, others[0]] : others.slice(0, 2);
    const big = IDS.filter((id) => !small.includes(id));
    await partition([small, big]);
    const before = await statuses(small);
    // A client on each side; only the majority may commit (the minority side's commitOffset must not move).
    const [botSmall, botBig] = [await newClient(`ch03-${gmSide}-s`, small[1]), await newClient(`ch03-${gmSide}-b`, big[0])];
    const [ackSmall, ackBig] = await Promise.all([botSmall.join(), botBig.join()]);
    await sleep(3000);
    const after = await statuses(small);
    const frozen = before.every((b) => after.find((a) => a.nodeId === b.nodeId)?.commitOffset === b.commitOffset);
    record(`${gmSide}_gm_small_side_commit_frozen`, frozen, frozen);
    record(`${gmSide}_gm_big_side_acked`, ackBig !== null, ackBig !== null);
    const gms = (await statuses()).filter((x) => x.role === 'GM');
    record(`${gmSide}_gm_gms_per_term_ok`, new Set(gms.map((x) => x.term)).size === gms.length, new Set(gms.map((x) => x.term)).size === gms.length);
    await Promise.all(IDS.map((id) => fault(id, 'heal')));
    await settledGm();
    await sameHash(`${gmSide}_gm_after_heal`);
    // The minority client is not stuck: on timeout it moves to another node and gets its ACK from the majority side.
    record(`${gmSide}_gm_small_side_client_acked_via_failover`, ackSmall !== null);
    botSmall.close();
    botBig.close();
  }
}

/** CH-06 / FT-01: a full bot game while a backup and then the GM are killed (2 nodes down); the game must end. */
async function ch06(): Promise<void> {
  const players = Number(arg('players', '6'));
  const killed: number[] = [];
  let phases = 0;
  const game = playGame({
    urls, count: players, seed, retryPct: 0, start: true, timeoutMs: 15 * 60_000,
    onEvent: (_b, e) => {
      if (e.name !== 'PhaseStarted' || ++phases % players !== 0) return; // once per phase (every bot sees it)
      const round = phases / players;
      if (round !== 2 && round !== 4) return;
      void statuses().then((s) => {
        const gm = s.find((x) => x.role === 'GM')?.nodeId;
        const victim = round === 2 ? s.find((x) => x.nodeId !== gm)?.nodeId : gm;
        if (victim === undefined) return;
        killed.push(victim);
        killNode(victim);
        console.log(`  · phase ${round}: killed node ${victim}${victim === gm ? ' (GM)' : ''}`);
      });
    },
  });
  const res = await game;
  record('nodes_killed', killed.join('+'), killed.length === 2);
  record('game_ended', res.ended, res.ended);
  record('winner', res.winner ?? 'none');
  await sameHash('survivors');
}

/** CH-07 / FT-02: a backup is down while `entries` commands commit; restart it, time the catch-up, compare hashes. */
async function ch07(): Promise<void> {
  const entries = Number(arg('entries', '50'));
  const gm = await settledGm();
  if (!gm) throw new Error('no settled GM');
  const victim = IDS.find((id) => id !== gm.nodeId)!;
  killNode(victim);
  const via = IDS.find((id) => id !== gm.nodeId && id !== victim)!;
  for (let i = 1; i <= entries; i++) {
    const bot = await newClient(`ch07-${i}`, via);
    await bot.join(); // joins beyond 10 players are rejected but still committed entries
    bot.close();
  }
  const target = (await statusOf(gm.nodeId))!.commitOffset;
  record('entries_while_down', target - gm.commitOffset);
  const t0 = Date.now();
  startNode(victim);
  const caught = await until(async () => ((await statusOf(victim))?.lastApplied ?? 0) >= target, 60_000);
  record('catchup_ms', caught ? Date.now() - t0 : 'timeout', caught !== null);
  await sameHash('after_restart');
}

/** Sanity check before measuring: one client command on a healthy cluster is acknowledged. */
async function smoke(): Promise<void> {
  const gm = await settledGm();
  record('gm', gm ? `node ${gm.nodeId} term ${gm.term}` : 'none', gm !== null);
  const bot = await newClient('smoke', argv.includes('--at-gm') ? gm!.nodeId : IDS.find((id) => id !== gm?.nodeId)!);
  const t0 = Date.now();
  const ack = await bot.join();
  bot.close();
  record('ack_ms', ack ? Date.now() - t0 : 'none', ack !== null);
}

const SCENARIOS: Record<string, () => Promise<void>> = { smoke, ch01, ch02, ch03, ch06, ch07 };

async function main(): Promise<void> {
  const run = SCENARIOS[test];
  if (!run) throw new Error(`usage: measure-ft <${Object.keys(SCENARIOS).join('|')}> [--seed n] …`);
  if (!existsSync('dist/src/main.js')) throw new Error('run `npm run build` first');
  // A cluster left running on these ports would answer instead of ours, and SIGKILL would then hit nothing.
  if ((await Promise.all(IDS.map(statusOf))).some((s) => s !== null)) throw new Error('ports already in use: stop the running cluster first');
  console.log(`${test} seed=${seed} config=${CONFIG} logs=${dataRoot}`);
  IDS.forEach(startNode);
  record('config_rpcTimeoutMs', config.rpcTimeoutMs);
  try {
    await run();
  } finally {
    alive().forEach(killNode);
  }
  console.log(failures === 0 ? 'PASS' : `FAIL (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  alive().forEach(killNode);
  process.exit(2);
});
