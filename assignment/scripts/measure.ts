/**
 * Measurements for the report (KR-09b, docs/09 NFR, docs/10 CH-*). Owner: Kras. One game per run: the cluster plays a
 * single game per lifetime, so restart it (docker compose down && up, or npm run demo:sim) before each run.
 *   npm run measure -- perf  [--seed 1] [--clients 10] [--cmds 100]        CH-04 / NFR-PERF-01: p95 ack ≤ 200 ms
 *   npm run measure -- dup   [--seed 1] [--players 8] [--retry 0.3]     CH-05 / NFR-CON-02 (GM killed at day 1)
 *   npm run measure -- ct09  [--seed 1] [--players 6]                       CT-09 / NFR-CON-05 (kill GM after PhaseClosed)
 * Every run also compares stateHash on all live nodes after each phase (NFR-CON-04).
 * Options: --nodes http://h:3001,... (Socket.IO)  --admin http://h:5001,... (HTTP admin, same order).
 * Results are appended to report/measurements.csv (time,test,seed,metric,value,pass).
 */
import { appendFileSync, existsSync } from 'node:fs';
import { createSeededRng } from '../src/transport/fault-injector';
import type { Bot } from './bot';
import { playGame, urlsFrom } from './bot-game';

interface Status { nodeId: number; role: string; term: number; ready: boolean; lastApplied: number; stateHash: string }
interface LogLine { offset: number; term: number; type: string; requestId?: string; clientId?: string; payload?: Record<string, unknown> }

const argv = process.argv.slice(2);
const arg = (name: string, def?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const test = argv[0];
const seed = Number(arg('seed', String(Math.floor(Math.random() * 1e6))));
const urls = urlsFrom(arg('nodes'));
const admins = (arg('admin') ?? process.env.WOLFNET_ADMIN ?? [1, 2, 3, 4, 5].map((i) => `http://localhost:500${i}`).join(',')).split(',');
const CSV = 'report/measurements.csv';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let failures = 0;

function record(metric: string, value: number | string | boolean, pass?: boolean): void {
  if (!existsSync(CSV)) appendFileSync(CSV, 'time,test,seed,metric,value,pass\n');
  appendFileSync(CSV, `${new Date().toISOString()},${test},${seed},${metric},${value},${pass === undefined ? '' : pass}\n`);
  if (pass === false) failures += 1;
  console.log(`  ${pass === undefined ? '·' : pass ? '✔' : '✖'} ${metric} = ${value}`);
}

async function http<T>(url: string, body?: unknown): Promise<T | null> {
  try {
    const res = await fetch(url, body === undefined ? { signal: AbortSignal.timeout(1500) } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(1500),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const statuses = async () => (await Promise.all(admins.map((a) => http<Status>(`${a}/status`)))).filter((s): s is Status => s !== null);
const adminOf = (nodeId: number) => admins[nodeId - 1];

async function findGm(timeoutMs = 10_000): Promise<Status> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const gm = (await statuses()).filter((s) => s.role === 'GM' && s.ready).sort((a, b) => b.term - a.term)[0];
    if (gm) return gm;
    await sleep(200);
  }
  throw new Error('no ready GM');
}

/**
 * NFR-CON-04: once every live node has applied the same offset, all stateHashes must be equal. Checks run while the
 * game goes on; main() awaits all of them, and a check that never sees the nodes agree on an offset counts as failed.
 */
const hashChecks = { done: 0, bad: 0, timedOut: 0 };
const pendingChecks: Promise<void>[] = [];
async function checkHashes(label: string): Promise<void> {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const s = await statuses();
    const applied = new Set(s.map((x) => x.lastApplied));
    if (s.length >= 3 && applied.size === 1) {
      hashChecks.done += 1;
      if (new Set(s.map((x) => x.stateHash)).size !== 1) {
        hashChecks.bad += 1;
        console.log(`  ✖ hash mismatch after ${label} at offset ${[...applied][0]}`);
      }
      return;
    }
    await sleep(150);
  }
  hashChecks.timedOut += 1;
  console.log(`  ✖ nodes never agreed on an offset after ${label} (hash not compared)`);
}

function onPhase(bot: Bot, e: { name: string; data: unknown }): void {
  if (bot.name.endsWith('1') && (e.name === 'PhaseStarted' || e.name === 'GameEnded')) {
    const d = e.data as { phase?: string; round?: number };
    pendingChecks.push(checkHashes(e.name === 'GameEnded' ? 'GameEnded' : `${d.phase} ${d.round}`));
  }
}

async function committedLogs(): Promise<Map<number, LogLine[]>> {
  const out = new Map<number, LogLine[]>();
  for (const [i, a] of admins.entries()) {
    const r = await http<{ entries: LogLine[] }>(`${a}/log?from=0`);
    if (r) out.set(i + 1, r.entries);
  }
  return out;
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN;
};

// ---------------------------------------------------------------------------------------------------------------

/**
 * CH-04: N clients (room max 10) send M write commands each, no faults. The bots finish night 1; during day 1 one
 * living client never votes, so the day stays open (barrier) and the others' votes are valid overwrites. That client
 * sends night actions instead: rejected (WRONG_PHASE) but still replicated, committed and applied before the ack.
 */
async function perf(): Promise<void> {
  const clients = Number(arg('clients', '10'));
  const cmds = Number(arg('cmds', '100'));
  const lat: number[] = [];
  let ok = 0;
  let rejected = 0;
  const { bots } = await playGame({ urls, count: clients, seed, retryPct: 0, start: true, autoAct: false, timeoutMs: 1, onEvent: onPhase });
  await Promise.all(bots.map((b) => b.act())); // night 1: wolves, guard, seer act → barrier closes the night
  const end = Date.now() + 30_000;
  while ((await bots[0].refresh())?.phase !== 'DAY' && Date.now() < end) await sleep(200);
  for (const b of bots) await b.refresh();
  const alive = bots.filter((b) => b.view?.players.find((p) => p.playerId === b.playerId)?.alive);
  const quiet = alive[alive.length - 1];
  const senders = bots;
  const rng = createSeededRng(seed);
  const t0 = Date.now();
  await Promise.all(senders.map(async (b) => {
    const targets = b.view!.players.filter((p) => p.alive && p.playerId !== b.playerId);
    for (let i = 0; i < cmds; i++) {
      const t = targets[Math.floor(rng() * targets.length)];
      const start = Date.now();
      const ack = b === quiet ? await b.nightAction('kill', t.name) : await b.vote(t.name);
      lat.push(Date.now() - start);
      if (ack?.ok) ok += 1;
      else rejected += 1;
    }
  }));
  const secs = (Date.now() - t0) / 1000;
  record('clients', senders.length);
  record('commands', lat.length);
  // Valid votes: every living client except the quiet one; the dead and the quiet client are rejected by the rules.
  const expected = alive.filter((b) => b !== quiet).length * cmds;
  record('accepted', ok, ok === expected);
  record('accepted_expected', expected);
  record('rejected_by_rules', rejected);
  record('throughput_cmd_per_s', (lat.length / secs).toFixed(1));
  record('p50_ms', pct(lat, 50));
  record('p95_ms', pct(lat, 95), pct(lat, 95) <= 200);
  record('max_ms', Math.max(...lat));
  bots.forEach((b) => b.close());
}

/** CH-05: bots resend 30% of acked commands with the same requestId, and the GM is killed when day 1 starts. */
async function dup(): Promise<void> {
  const players = Number(arg('players', '8'));
  let killTask: Promise<boolean> | null = null;
  /** true only once the GM's admin endpoint stops answering, i.e. the node is really down. */
  const killGm = async (): Promise<boolean> => {
    const gm = await findGm().catch(() => null);
    if (!gm || !(await http(`${adminOf(gm.nodeId)}/fault/kill`, {}))) return false;
    for (let i = 0; i < 20; i++) {
      if (!(await http<Status>(`${adminOf(gm.nodeId)}/status`))) {
        console.log(`  · killed GM node ${gm.nodeId} (term ${gm.term}) at the start of day 1`);
        return true;
      }
      await sleep(150);
    }
    return false;
  };
  const res = await playGame({
    urls, count: players, seed, retryPct: Number(arg('retry', '0.3')), start: true,
    onEvent: (b, e) => {
      onPhase(b, e);
      const d = e.data as { phase?: string; round?: number };
      if (!killTask && e.name === 'PhaseStarted' && d.phase === 'DAY' && d.round === 1) killTask = killGm();
    },
  });
  await sleep(1500);
  const logs = await committedLogs();
  let worst = 0;
  for (const [node, entries] of logs) {
    const ids = entries.filter((e) => e.requestId).map((e) => e.requestId!);
    const dupes = ids.length - new Set(ids).size;
    worst = Math.max(worst, dupes);
    console.log(`  · node ${node}: ${entries.length} entries, ${ids.length} with requestId, ${dupes} duplicate`);
  }
  const killed = killTask ? await killTask : false;
  record('gm_killed', killed, killed);
  record('game_ended', res.ended, res.ended);
  record('duplicates_sent', res.bots.reduce((n, b) => n + b.duplicatesSent, 0));
  record('duplicate_requestIds_in_log', worst, worst === 0);
  res.bots.forEach((b) => b.close());
}

/** CT-09: the GM dies right after it appends PhaseClosed of night 1; the night must be resolved exactly once. */
async function ct09(): Promise<void> {
  const players = Number(arg('players', '6'));
  const gm = await findGm();
  await http(`${adminOf(gm.nodeId)}/fault/kill-after`, { entryType: 'PhaseClosed' });
  console.log(`  · armed kill-after PhaseClosed on GM node ${gm.nodeId}`);
  const res = await playGame({ urls, count: players, seed, retryPct: 0, start: true, onEvent: onPhase });
  await sleep(1500);
  const after = await statuses();
  const gone = after.length > 0 && after.every((s) => s.nodeId !== gm.nodeId);
  record('gm_killed', gone, gone);
  const entries = [...(await committedLogs()).values()].sort((a, b) => b.length - a.length)[0] ?? [];
  const resolved = new Map<number, number>();
  let saved = true;
  let kill: string | null = null;
  let protect: string | null = null;
  let open = false;
  for (const e of entries) {
    const p = e.payload ?? {};
    if (e.type === 'PhaseStarted') [kill, protect, open] = [null, null, p.phase === 'NIGHT'];
    if (e.type === 'PhaseClosed') open = false; // actions after the barrier are rejected (PHASE_CLOSED): ignore them
    if (open && e.type === 'NightAction' && p.kind === 'kill') kill = String(p.targetId); // the last wolf entry counts
    if (open && e.type === 'NightAction' && p.kind === 'protect') protect = String(p.targetId);
    if (e.type === 'NightResolved') {
      resolved.set(Number(p.round), (resolved.get(Number(p.round)) ?? 0) + 1);
      if (kill && kill === protect && (p.deaths as string[]).includes(kill)) saved = false; // "dead and saved"
    }
  }
  record('night1_resolved_count', resolved.get(1) ?? 0, resolved.get(1) === 1);
  record('every_night_resolved_once', [...resolved.values()].every((n) => n === 1), [...resolved.values()].every((n) => n === 1));
  record('no_dead_and_saved', saved, saved);
  record('game_ended', res.ended, res.ended);
  res.bots.forEach((b) => b.close());
}

async function main(): Promise<void> {
  const tests: Record<string, () => Promise<void>> = { perf, dup, ct09 };
  if (!tests[test]) {
    console.error('usage: npm run measure -- perf|dup|ct09 [--seed n] ...  (restart the cluster before each run)');
    process.exit(2);
  }
  console.log(`measure ${test}, seed ${seed}, ${urls.length} nodes`);
  await tests[test]();
  await Promise.all(pendingChecks);
  record('hash_checks', hashChecks.done, hashChecks.done > 0);
  record('hash_checks_timed_out', hashChecks.timedOut, hashChecks.timedOut === 0);
  record('hash_mismatches', hashChecks.bad, hashChecks.bad === 0);
  console.log(failures === 0 ? 'PASS' : `FAIL (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
