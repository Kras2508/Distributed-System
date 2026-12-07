import type { DomainEvent } from '../../../src/game/game-state';
import type { ClientAck } from '../../../src/gateway/command-forwarder';
import { GameGateway, type ClientSocket } from '../../../src/gateway/game.gateway';
import { GameNode } from '../../../src/gateway/game-node';
import { GameService } from '../../../src/gateway/game.service';
import { TokenService } from '../../../src/gateway/token.service';
import { FakeActionLog } from '../../../src/replication/fake-action-log';
import type { ProposedEntry } from '../../../src/shared/ports/action-log.port';

async function setup() {
  const log = new FakeActionLog({ nodeId: 1 });
  const node = new GameNode();
  await node.attach({ actionLog: log, deadlines: { NIGHT: 1000, DAY: 1000 }, timers: { setTimeout: () => 0, clearTimeout: () => undefined } });
  const submitted: ProposedEntry[] = [];
  const forwarder = {
    submit: async (cmd: ProposedEntry): Promise<ClientAck> => {
      submitted.push(cmd);
      const { offset } = await log.propose(cmd);
      const r = node.lookupProcessed(cmd.requestId!)!;
      return r.ok ? { ok: true, offset } : { ok: false, offset, reason: r.reason };
    },
  };
  let n = 0;
  const svc = new GameService({ nodeId: 3, node, forwarder, tokens: new TokenService(), newId: () => `id${++n}`, newSeed: () => 1234 });
  return { svc, node, submitted, log };
}

class FakeSocket implements ClientSocket {
  rooms = new Set<string>();
  constructor(public id: string) {}
  join(r: string | string[]) {
    (Array.isArray(r) ? r : [r]).forEach((x) => this.rooms.add(x));
  }
}

describe('UT-M8-03 GameService protocol and tokens', () => {
  it('UT-M8-03 join issues playerId p-<node>-<id> and a token; only the token hash enters the log', async () => {
    const { svc, submitted } = await setup();
    const ack = await svc.join({ name: ' An ', requestId: 'tmp-1', clientSeq: 1 });
    expect(ack).toEqual({ ok: true, playerId: 'p-3-id1', token: expect.stringMatching(/^[0-9a-f]{32}$/), offset: 2 });
    const payload = submitted[0].payload as { tokenHash: string; name: string };
    expect(payload.name).toBe('An');
    expect(JSON.stringify(submitted[0])).not.toContain((ack as { token: string }).token);
    expect(payload.tokenHash).toBe(TokenService.hash((ack as { token: string }).token));
  });

  it('UT-M8-03 a retried join with the same requestId on this node returns the same player and token', async () => {
    const { svc, submitted } = await setup();
    const a = await svc.join({ name: 'An', requestId: 'tmp-1', clientSeq: 1 });
    const b = await svc.join({ name: 'An', requestId: 'tmp-1', clientSeq: 1 });
    expect(b).toEqual(a);
    expect(submitted).toHaveLength(1);
  });

  it('UT-M8-03 commands with a wrong or missing token are refused before reaching the log', async () => {
    const { svc, submitted } = await setup();
    const a = await svc.join({ name: 'An', requestId: 'tmp-1', clientSeq: 1 });
    if (!a.ok) throw new Error('join failed');
    const before = submitted.length;
    expect(await svc.start({ playerId: a.playerId, token: 'f'.repeat(32), requestId: 'x-1', clientSeq: 2 })).toEqual({ ok: false, reason: 'BAD_TOKEN' });
    expect(await svc.castVote({ playerId: a.playerId, requestId: 'x-2', clientSeq: 3, targetId: 'q' })).toEqual({ ok: false, reason: 'BAD_TOKEN' });
    expect(svc.resume({ playerId: a.playerId, token: 'nope', lastOffset: 0 })).toEqual({ ok: false, reason: 'BAD_TOKEN' });
    expect(svc.view({ playerId: 'ghost', token: a.token })).toEqual({ ok: false, reason: 'BAD_TOKEN' });
    expect(submitted).toHaveLength(before);
  });

  it('UT-M8-03 malformed messages are BAD_REQUEST', async () => {
    const { svc } = await setup();
    expect(await svc.join({ name: '', requestId: 'r', clientSeq: 1 })).toEqual({ ok: false, reason: 'BAD_REQUEST' });
    expect(await svc.join({ name: 'A', clientSeq: 1 })).toEqual({ ok: false, reason: 'BAD_REQUEST' });
    expect(await svc.nightAction({ playerId: 'p', token: 't', requestId: 'r', clientSeq: 1, kind: 'fly' as never, targetId: 'x' })).toEqual({ ok: false, reason: 'BAD_REQUEST' });
    expect(await svc.castVote({ playerId: 'p', token: 't', requestId: 'r', clientSeq: 1 })).toEqual({ ok: false, reason: 'BAD_REQUEST' });
  });

  it('UT-M8-03 start puts a seed drawn before append into GameStarted and the view hides other roles until the end', async () => {
    const { svc, submitted, node } = await setup();
    const acks = [];
    for (let i = 0; i < 5; i += 1) acks.push(await svc.join({ name: `N${i}`, requestId: `t${i}-1`, clientSeq: 1 }));
    const host = acks[0] as { playerId: string; token: string };
    expect((await svc.start({ ...host, requestId: 'h-2', clientSeq: 2 })).ok).toBe(true);
    expect(submitted.at(-1)!.payload).toEqual({ seed: 1234, requestedBy: host.playerId });
    const view = svc.view(host) as { players: Record<string, unknown>[]; you: { role: string } };
    expect(view.you.role).toBe(node.state.players.get(host.playerId)!.role);
    expect(view.players.every((p) => !('role' in p))).toBe(true);
    const resumed = svc.resume({ ...host, lastOffset: 0 });
    expect(resumed.ok && resumed.missed.every((e) => e.topic === 'game' || e.topic === `player:${host.playerId}` || (e.topic === 'wolves' && view.you.role === 'WOLF'))).toBe(true);
  });
});

describe('UT-M8-01 GameGateway rooms', () => {
  it('UT-M8-01 join puts the socket in game and player:<id>; a player who becomes a wolf joins wolves before WolfTeam', async () => {
    const { svc, node } = await setup();
    const gw = new GameGateway(svc);
    const sent: [string, DomainEvent][] = [];
    gw.server = { to: (room) => ({ emit: (_e, data) => sent.push([room, data as DomainEvent]) }) };
    node.publisher.onEvent((e) => gw.broadcast(e));
    const sockets: FakeSocket[] = [];
    const acks: { playerId: string; token: string }[] = [];
    for (let i = 0; i < 5; i += 1) {
      const s = new FakeSocket(`s${i}`);
      sockets.push(s);
      acks.push((await gw.handleJoin(s, { name: `N${i}`, requestId: `t${i}-1`, clientSeq: 1 })) as { playerId: string; token: string });
    }
    expect([...sockets[1].rooms].sort()).toEqual(['game', `player:${acks[1].playerId}`]);
    const lateSocket = new FakeSocket('late');
    const before = sent.length;
    await gw.handleJoin(lateSocket, { name: '', requestId: 'bad', clientSeq: 1 });
    expect(lateSocket.rooms).toEqual(new Set(['game']));
    expect(sent.length).toBe(before);
    expect(await gw.handleStart({ ...acks[0], requestId: 'h-2', clientSeq: 2 })).toEqual(expect.objectContaining({ ok: true }));
    const wolfIdx = acks.findIndex((a) => node.state.players.get(a.playerId)!.role === 'WOLF');
    sockets.forEach((s, i) => expect(s.rooms.has('wolves')).toBe(i === wolfIdx));
    expect(sent.filter(([room]) => room === 'wolves').map(([, e]) => e.name)).toEqual(['WolfTeam']);
    expect(sent.some(([room, e]) => room === 'game' && e.name === 'RoleAssigned')).toBe(false);
  });

  it('UT-M8-01 resume with a valid token re-enters the rooms on a new socket; disconnect forgets the socket', async () => {
    const { svc } = await setup();
    const gw = new GameGateway(svc);
    const a = (await gw.handleJoin(new FakeSocket('old'), { name: 'A', requestId: 't-1', clientSeq: 1 })) as { playerId: string; token: string };
    const fresh = new FakeSocket('new');
    const ack = gw.handleResume(fresh, { ...a, lastOffset: 0 });
    expect(ack.ok).toBe(true);
    expect(fresh.rooms.has(`player:${a.playerId}`)).toBe(true);
    const intruder = new FakeSocket('evil');
    expect(gw.handleResume(intruder, { playerId: a.playerId, token: 'x', lastOffset: 0 }).ok).toBe(false);
    expect(intruder.rooms.size).toBe(0);
    gw.handleDisconnect(fresh);
    expect(gw.handleState(new FakeSocket('again'), a).ok).toBe(true);
  });
});
