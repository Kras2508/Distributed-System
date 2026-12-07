/**
 * CT-07: a full 6-player game on one node over FakeActionLog, driven through the same GameService the
 * Socket.IO gateway uses (KR-04e). Owner: Kras.
 */
import type { Core } from '../../src/bootstrap/core';
import { createApp, type WolfApp } from '../../src/bootstrap/app';
import type { DomainEvent } from '../../src/game/game-state';
import { FakeActionLog } from '../../src/replication/fake-action-log';
import type { SnapshotData } from '../../src/shared/ports/hooks.port';
import type { RoleCard } from '../../src/shared/types/entries';

function fakeCore(log: FakeActionLog, saved: SnapshotData[]): Core {
  return {
    actionLog: log,
    snapshots: { save: async (s) => void saved.push(s), load: async () => null },
    faults: {} as Core['faults'],
    forward: { forward: async () => ({ ok: false, reason: 'NOT_LEADER' }), whoIsGM: async () => null },
    peers: [],
    status: () => ({ lamport: 5 }) as ReturnType<Core['status']>,
    stop: async () => undefined,
  };
}

const timers = { pending: [] as (() => void)[], setTimeout(fn: () => void) { this.pending.push(fn); return this.pending.length; }, clearTimeout() {} };

async function app(): Promise<{ app: WolfApp; log: FakeActionLog; saved: SnapshotData[] }> {
  let id = 0;
  const log = new FakeActionLog({ nodeId: 1 });
  const saved: SnapshotData[] = [];
  const a = createApp(1, { listen: false, timers, newSeed: () => 42, newId: () => `u${++id}` });
  await a.attach(fakeCore(log, saved));
  return { app: a, log, saved };
}

describe('CT-07 full game on FakeActionLog', () => {
  it('CT-07 six players join, play night and day through the client protocol, and the game reaches GameEnded', async () => {
    const { app: a, log, saved } = await app();
    const svc = a.service!;
    const seq = new Map<string, number>();
    const req = (who: string) => {
      const n = (seq.get(who) ?? 0) + 1;
      seq.set(who, n);
      return { requestId: `${who}-${n}`, clientSeq: n };
    };
    const players: { playerId: string; token: string; name: string }[] = [];
    for (const name of ['An', 'Binh', 'Chi', 'Dung', 'Em', 'Giang']) {
      const ack = await svc.join({ name, ...req(name) });
      if (!ack.ok) throw new Error(ack.reason);
      seq.set(ack.playerId, seq.get(name)!); // clientSeq continues per player after join
      players.push({ playerId: ack.playerId, token: ack.token, name });
    }
    const [host] = players;
    const auth = (p: (typeof players)[number]) => ({ playerId: p.playerId, token: p.token, ...req(p.playerId) });
    expect((await svc.start(auth(players[1]))).reason).toBe('NOT_HOST');
    expect((await svc.start(auth(host))).ok).toBe(true);

    const roleOf = (p: (typeof players)[number]) => (svc.view({ playerId: p.playerId, token: p.token }).you as { role: RoleCard }).role;
    const find = (r: RoleCard) => players.filter((p) => roleOf(p) === r);
    const [wolf] = find('WOLF');
    const [guard] = find('GUARD');
    const [seer] = find('SEER');
    const [v1, v2] = find('VILLAGER');
    expect(a.node.state.phase).toBe('NIGHT');

    expect((await svc.nightAction({ ...auth(wolf), kind: 'kill', targetId: v1.playerId })).ok).toBe(true);
    expect((await svc.nightAction({ ...auth(guard), kind: 'protect', targetId: v2.playerId })).ok).toBe(true);
    const inspect = await svc.nightAction({ ...auth(seer), kind: 'inspect', targetId: wolf.playerId });
    expect(inspect.ok).toBe(true);
    expect(a.node.state).toEqual(expect.objectContaining({ phase: 'DAY', round: 1 }));
    expect(a.node.state.players.get(v1.playerId)!.alive).toBe(false);

    const alive = players.filter((p) => a.node.state.players.get(p.playerId)!.alive);
    for (const p of alive) expect((await svc.castVote({ ...auth(p), targetId: wolf.playerId })).ok).toBe(true);

    expect(a.node.state).toEqual(expect.objectContaining({ phase: 'ENDED', winner: 'VILLAGERS' }));
    const types = log.entries().map((e) => e.type);
    expect(types.filter((t) => t === 'NightResolved')).toHaveLength(1);
    expect(types.slice(-3)).toEqual(['PhaseClosed', 'VoteTallied', 'GameEnded']);
    expect(saved.length).toBeGreaterThanOrEqual(2);

    const seerEvents = a.node.publisher.replayFrom(a.node.state, seer.playerId, 0) as DomainEvent[];
    expect(seerEvents.find((e) => e.name === 'SeerResult')!.data).toEqual({ targetId: wolf.playerId, isWolf: true });
    const villagerEvents = a.node.publisher.replayFrom(a.node.state, v2.playerId, 0);
    expect(villagerEvents.some((e) => e.name === 'SeerResult' || e.topic === 'wolves')).toBe(false);
    await a.stop();
  });

  it('CT-07 admin wiring: /log sees committed entries and kill-after fires when the GM proposes the armed type', async () => {
    const exit = jest.fn();
    const log = new FakeActionLog({ nodeId: 1 });
    const a = createApp(1, { listen: false, timers, exit, newSeed: () => 7 });
    await a.attach(fakeCore(log, []));
    a.admin!.killAfter('PhaseStarted');
    const svc = a.service!;
    const acks = [];
    for (let i = 0; i < 5; i += 1) acks.push(await svc.join({ name: `N${i}`, requestId: `t${i}`, clientSeq: 1 }));
    expect(exit).not.toHaveBeenCalled();
    const host = acks[0] as { playerId: string; token: string };
    await svc.start({ ...host, requestId: 'h2', clientSeq: 2 });
    expect(exit).toHaveBeenCalledWith(1);
    expect(a.admin!.log(0).map((e) => e.type)).toEqual(log.entries().map((e) => e.type));
    expect(a.admin!.log(0).at(-1)!.type).toBe('PhaseStarted');
    expect(a.admin!.log(0).every((e) => e.lamport === 5)).toBe(true);
    await a.stop();
  });
});
