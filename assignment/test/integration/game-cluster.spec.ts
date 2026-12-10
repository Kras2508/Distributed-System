/**
 * CT-08, CT-09, CT-10: the game on 5 real replicating nodes (ClusterHarness + RaftActionLog), with GM failures.
 * Owner: Kras. One deterministic script plays the game; the same script on one FakeActionLog node (as CT-07) is the
 * reference, so "same result as without failures" is a direct comparison of the committed results.
 */
import { createApp, type WolfApp } from '../../src/bootstrap/app';
import type { Core } from '../../src/bootstrap/core';
import type { GameState } from '../../src/game/game-state';
import type { ClientAck } from '../../src/gateway/command-forwarder';
import type { GameService } from '../../src/gateway/game.service';
import { FakeActionLog } from '../../src/replication/fake-action-log';
import type { LogEntry } from '../../src/shared/ports/action-log.port';
import type { EntryType, NightKind } from '../../src/shared/types/entries';
import { ClusterHarness, type HarnessNode } from './cluster-harness';

const NAMES = ['An', 'Binh', 'Chi', 'Dung', 'Em', 'Giang'];
const SEED = 4242;
const ENTRY_NODE_FOR_JOIN = 1;

interface Player { playerId: string; token: string; name: string; seq: number }

/** Where the script runs: a GameService to send through, the applied state to read, a way to wait. */
interface Env {
  service(): GameService;
  state(): GameState;
  settle<T>(p: Promise<T>): Promise<T>;
  /** Called once each time a new phase (or the end) is applied, before anyone acts in it. */
  onPhase?(phase: string, round: number): Promise<void>;
  /** After a transient ack: move to another entry node before resending. */
  nextEntry?(): void;
}

/** Acks that mean "not decided yet": a client resends the SAME request (docs/08 §8.2, scripts/client-session.ts). */
const TRANSIENT = new Set(['TIMEOUT', 'NOT_LEADER', 'NOT_READY', 'NO_RESULT']);

/** The game's outcome as committed: every result entry and the winner. */
const outcome = (entries: LogEntry[]) =>
  entries
    .filter((e) => ['NightResolved', 'VoteTallied', 'GameEnded'].includes(e.type))
    .map((e) => ({ type: e.type, payload: e.payload }));

const appOpts = (onProposed?: (t: EntryType) => void) => {
  let n = 0;
  return { listen: false, newSeed: () => SEED, newId: () => `u${++n}`, deadlines: { NIGHT: 30_000, DAY: 60_000 }, onProposed };
};

/**
 * Deterministic script: night → wolves kill the first living non-wolf by name, the guard protects that same player on
 * odd rounds (a "saved" night) and the first other living player on even rounds, the seer inspects the first living
 * other; day → everyone votes the first living player by name other than themselves. Ends at GameEnded.
 */
async function playScript(env: Env): Promise<void> {
  const players: Player[] = [];
  const req = (p: Player) => ({ playerId: p.playerId, token: p.token, requestId: `${p.name}-${++p.seq}`, clientSeq: p.seq });
  for (const name of NAMES) {
    const ack = await env.settle(env.service().join({ name, requestId: `${name}-1`, clientSeq: 1 }));
    if (!ack.ok) throw new Error(`join ${name}: ${ack.reason}`);
    players.push({ playerId: ack.playerId, token: ack.token, name, seq: 1 });
  }
  const send = async (p: Player, cmd: (s: GameService, r: ReturnType<typeof req>) => Promise<ClientAck>) => {
    const r = req(p); // built once: every resend carries the same requestId and clientSeq
    for (let attempt = 0; attempt < 6; attempt++) {
      const ack = await env.settle(cmd(env.service(), r));
      if (ack.ok) return;
      if (!TRANSIENT.has(ack.reason ?? '')) throw new Error(`${p.name}: ${ack.reason}`);
      env.nextEntry?.();
    }
    throw new Error(`${p.name}: still no decision after 6 attempts`);
  };
  await send(players[0], (s, r) => s.start(r));

  let seen = '';
  let lastProtected: string | null = null;
  for (let guard = 0; guard < 40; guard++) {
    const s = await waitPhase(env, seen);
    seen = `${s.phase}:${s.round}`;
    await env.onPhase?.(s.phase, s.round);
    if (s.phase === 'ENDED') return;
    const st = env.state();
    const alive = players.filter((p) => st.players.get(p.playerId)!.alive).sort((a, b) => a.name.localeCompare(b.name));
    const role = (p: Player) => st.players.get(p.playerId)!.role;
    if (st.phase === 'NIGHT') {
      const victim = alive.find((p) => role(p) !== 'WOLF')!;
      for (const p of alive) {
        const r = role(p);
        let kind: NightKind | null = null;
        let target: Player | undefined;
        if (r === 'WOLF') [kind, target] = ['kill', victim];
        if (r === 'SEER') [kind, target] = ['inspect', alive.find((x) => x !== p)];
        if (r === 'GUARD') {
          const pick = st.round % 2 === 1 ? victim : alive.find((x) => x.playerId !== victim.playerId);
          target = pick && pick.playerId !== lastProtected ? pick : alive.find((x) => x.playerId !== lastProtected);
          kind = 'protect';
          lastProtected = target!.playerId;
        }
        if (kind && target) await send(p, (svc, rq) => svc.nightAction({ ...rq, kind: kind!, targetId: target!.playerId }));
      }
    } else if (st.phase === 'DAY') {
      for (const p of alive) {
        const target = alive.find((x) => x !== p)!;
        await send(p, (svc, rq) => svc.castVote({ ...rq, targetId: target.playerId }));
      }
    }
  }
  throw new Error('game did not end');
}

/** Waits (advancing time) until the applied phase differs from `seen`. */
async function waitPhase(env: Env, seen: string): Promise<GameState> {
  for (let i = 0; i < 2000; i++) {
    const s = env.state();
    if (s.phase !== 'LOBBY' && `${s.phase}:${s.round}` !== seen) return s;
    await env.settle(Promise.resolve());
  }
  throw new Error(`stuck after ${seen}`);
}

/** Runs `p` while advancing the harness clock, so timers and replication make progress. */
function settler(h: ClusterHarness) {
  return async <T>(p: Promise<T>): Promise<T> => {
    let done = false;
    let value: T | undefined;
    let error: unknown;
    p.then((v) => ((done = true), (value = v)), (e: unknown) => ((done = true), (error = e)));
    await h.advance(10);
    for (let t = 0; !done && t < 30_000; t += 50) await h.advance(50);
    if (!done) throw new Error('operation did not finish in 30 s of simulated time');
    if (error) throw error;
    return value as T;
  };
}

/** Reference run: the same script on one node over FakeActionLog (no replication, no failures). */
async function reference(): Promise<ReturnType<typeof outcome>> {
  const log = new FakeActionLog({ nodeId: ENTRY_NODE_FOR_JOIN });
  const app = createApp(ENTRY_NODE_FOR_JOIN, appOpts());
  const core = {
    actionLog: log,
    snapshots: { save: async () => undefined, load: async () => null },
    forward: { forward: async () => ({ ok: false, reason: 'NOT_LEADER' }), whoIsGM: async () => null },
    peers: [],
    status: () => ({ lamport: 0 }),
    stop: async () => undefined,
  } as unknown as Core;
  await app.attach(core);
  const settle = async <T>(p: Promise<T>) => {
    await jest.advanceTimersByTimeAsync(10);
    return p;
  };
  await playScript({ service: () => app.service!, state: () => app.node.state, settle });
  await app.stop();
  return outcome(log.entries());
}

/** A 5-node cluster where every node runs the game; `onProposed` sees each GM proposal (for kill-after). */
async function cluster(seed: number, onProposed?: (id: number, t: EntryType) => void) {
  const apps = new Map<number, WolfApp>();
  const h = new ClusterHarness({
    n: 5,
    seed,
    makeApp: (id) => {
      const app = createApp(id, appOpts((t) => onProposed?.(id, t)));
      apps.set(id, app);
      return app;
    },
  });
  await h.start();
  const settle = settler(h);
  await h.waitForLeader(10_000);
  const alive = () => [1, 2, 3, 4, 5].filter((id) => h.node(id).alive);
  /** Commands enter through a living node; joins all go through node 1 so playerIds match the reference run. */
  let entry = ENTRY_NODE_FOR_JOIN;
  const env: Env = {
    service: () => apps.get(h.node(entry).alive ? entry : (entry = alive().find((id) => id !== h.leader()?.id) ?? alive()[0]))!.service!,
    state: () => apps.get(alive().sort((a, b) => h.node(b).committed.length - h.node(a).committed.length)[0])!.node.state,
    settle,
    nextEntry: () => {
      const ids = alive();
      entry = ids[(ids.indexOf(entry) + 1) % ids.length];
    },
  };
  return { h, apps, env, settle, alive };
}

/** Kills the ready GM, waits for the next ready GM, then brings the old one back (it catches up as a backup). */
async function failover(h: ClusterHarness, settle: <T>(p: Promise<T>) => Promise<T>): Promise<number> {
  const old = await h.waitForLeader(10_000);
  await h.kill(old.id);
  let next: HarnessNode | null = null;
  for (let t = 0; t < 15_000 && !(next && next.consensus.roleInfo().ready); t += 50) {
    await h.advance(50);
    next = h.leader();
  }
  if (!next) throw new Error('no new GM');
  await settle(h.restart(old.id));
  return next.id;
}

const resultsOf = (node: HarnessNode) => outcome(node.committed);
const hashes = (apps: Map<number, WolfApp>, ids: number[]) => new Set(ids.map((id) => apps.get(id)!.node.stateHash()));

describe('CT-08..10 game on the replicated log', () => {
  let ref: ReturnType<typeof outcome>;

  beforeAll(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);
    ref = await reference();
    jest.useRealTimers();
    expect(ref.at(-1)?.type).toBe('GameEnded');
    expect(ref.filter((e) => e.type === 'NightResolved').length).toBeGreaterThanOrEqual(1);
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(10_000);
  });
  afterEach(() => jest.useRealTimers());

  it('CT-08 full game on RaftActionLog, GM killed at the start of every phase → same result as without failures', async () => {
    const { h, apps, env, settle, alive } = await cluster(7);
    let kills = 0;
    let phases = 0;
    env.onPhase = async (phase) => {
      if (phase === 'ENDED') return;
      phases += 1;
      await failover(h, settle);
      kills += 1;
    };
    await playScript(env);
    await h.advance(2000);
    expect(phases).toBeGreaterThanOrEqual(2);
    expect(kills).toBe(phases); // one GM failure in every phase of the game
    expect(h.leader()!.consensus.roleInfo().term).toBeGreaterThan(kills); // every kill forced a new term
    for (const id of alive()) expect(resultsOf(h.node(id))).toEqual(ref);
    expect(hashes(apps, alive()).size).toBe(1);
    h.assertInvariants();
    await h.stop();
  }, 120_000);

  for (const seed of Array.from({ length: 50 }, (_, i) => i + 1)) {
    it(`CT-09 GM dies right after proposing PhaseClosed of night 1 (seed ${seed}) → one NightResolved, same result`, async () => {
      let armed = true;
      let killedGm = 0;
      let resolvedBeforeKill: boolean | null = null; // recorded in the callback, asserted in the test body
      const box: { h?: ClusterHarness; apps?: Map<number, WolfApp> } = {};
      const ctx = await cluster(seed, (id, type) => {
        // onProposed only carries the type: read phase/round from the proposing GM's applied state.
        const st = box.apps?.get(id)?.node.state;
        if (armed && type === 'PhaseClosed' && st?.phase === 'NIGHT' && st.round === 1) {
          armed = false;
          killedGm = id;
          // No expect here: onProposed runs inside propose(), where a throw may be swallowed.
          resolvedBeforeKill = box.h!.node(id).committed.some((e) => e.type === 'NightResolved');
          void box.h!.kill(id); // before the entry can reach a majority, as admin kill-after does
        }
      });
      box.h = ctx.h;
      box.apps = ctx.apps;
      await playScript(ctx.env);
      await ctx.h.advance(2000);
      expect(armed).toBe(false);
      // Night 1 was not resolved anywhere yet when the GM died (it had only just proposed PhaseClosed).
      expect(resolvedBeforeKill).toBe(false);
      expect(ctx.h.leader()!.id).not.toBe(killedGm);
      for (const id of ctx.alive()) {
        const nr = ctx.h.node(id).committed.filter((e) => e.type === 'NightResolved' && (e.payload as { round: number }).round === 1);
        expect(nr).toHaveLength(1);
        expect(resultsOf(ctx.h.node(id))).toEqual(ref);
      }
      expect(hashes(ctx.apps, ctx.alive()).size).toBe(1);
      ctx.h.assertInvariants();
      await ctx.h.stop();
    }, 120_000);
  }

  it('CT-10 the same requestId retried through a second GM → one entry in the log, the old result returned', async () => {
    const { h, apps, settle, alive } = await cluster(3);
    const gm = await h.waitForLeader(10_000);
    const via = alive().find((id) => id !== gm.id)!;
    // Six players join through one node (a join's token only works on the node that issued it, ADR-06).
    const players: { playerId: string; token: string }[] = [];
    for (const name of NAMES) {
      const ack = await settle(apps.get(via)!.service!.join({ name, requestId: `${name}-1`, clientSeq: 1 }));
      if (!ack.ok) throw new Error(`join ${name}: ${ack.reason}`);
      players.push(ack);
    }
    // The command under test is the host's `start`: accepted (its ack has an offset), and a second copy applied
    // without dedup would be rejected as WRONG_PHASE, so the retry's ack tells dedup apart.
    const start = { ...players[0], requestId: 'An-2', clientSeq: 2 };
    const rid = start.requestId;

    // First attempt goes through GM 1 and is committed by a majority; then GM 1 dies and the client never uses
    // that ack ("reply lost"). Asserting the commit first is what makes the retry a real duplicate.
    void apps.get(via)!.service!.start(start).catch(() => null);
    const committedOn = () => alive().filter((id) => h.node(id).committed.some((e) => e.requestId === rid));
    for (let t = 0; t < 10_000 && committedOn().length < 3; t += 50) await h.advance(50);
    expect(committedOn().length).toBeGreaterThanOrEqual(3);
    const firstOffset = gm.committed.find((e) => e.requestId === rid)!.offset;
    await failover(h, settle);
    expect(h.leader()!.id).not.toBe(gm.id);

    // Retry with the SAME requestId through another node and the new GM → the old result, no new entry.
    const other = alive().find((id) => id !== via && id !== h.leader()?.id)!;
    const retry = await settle(apps.get(other)!.service!.start(start));
    const again = await settle(apps.get(via)!.service!.start(start));
    expect(retry).toMatchObject({ ok: true, offset: firstOffset });
    expect(again).toMatchObject({ ok: true, offset: firstOffset });
    await h.advance(1000);
    for (const id of alive()) {
      expect(h.node(id).committed.filter((e) => e.requestId === rid)).toHaveLength(1);
      expect(h.node(id).committed.filter((e) => e.type === 'GameStarted')).toHaveLength(1);
    }
    expect(hashes(apps, alive()).size).toBe(1);
    h.assertInvariants();
    await h.stop();
  }, 60_000);
});
