import { ClientSession, type SavedSession, type SessionStore, type Transport } from '../../../scripts/client-session';

function memStore(initial?: SavedSession): SessionStore & { saved: SavedSession | null } {
  return {
    saved: initial ? structuredClone(initial) : null,
    load() {
      return this.saved ? structuredClone(this.saved) : null;
    },
    save(s) {
      this.saved = structuredClone(s);
    },
  };
}

const ids = () => {
  let n = 0;
  return () => `r${++n}`;
};

describe('UT-M8-03 client session: pendingUnacked and resend with the same requestId', () => {
  it('UT-M8-03 client: join stores playerId/token; later commands carry auth and increasing clientSeq', async () => {
    const store = memStore();
    const s = new ClientSession('an', store, ids());
    expect(s.command('vote bob', () => 'p2')).toBe('join first');
    s.command('join An', () => null);
    const t: Transport = { request: async () => ({ ok: true, playerId: 'p-1-a', token: 'tok', offset: 1 }) };
    await s.flush(t);
    expect(store.saved).toEqual(expect.objectContaining({ playerId: 'p-1-a', token: 'tok', clientSeq: 1 }));
    expect(s.command('join An', () => null)).toBe('already joined');
    expect(s.command('vote bob', (n) => (n === 'bob' ? 'p2' : null))).toEqual({
      event: 'castVote',
      payload: { playerId: 'p-1-a', token: 'tok', targetId: 'p2', requestId: 'r2', clientSeq: 2 },
    });
  });

  it('UT-M8-03 client: a command whose ack never arrives stays pending across a restart and is resent with the same requestId', async () => {
    const store = memStore({ name: 'an', playerId: 'p', token: 't', lastOffset: 5, clientSeq: 3 });
    const s = new ClientSession('an', store, ids());
    s.command('kill chi', () => 'p3');
    await expect(s.flush({ request: async () => Promise.reject(new Error('timeout')) })).rejects.toThrow('timeout');
    expect(s.command('start', () => null)).toBe('still waiting for nightAction');

    const reborn = new ClientSession('an', store, ids());
    const sent: [string, unknown][] = [];
    const t: Transport = {
      request: async (event, payload) => {
        sent.push([event, payload]);
        return event === 'resume' ? { ok: true, missed: [{ offset: 5, topic: 'game', name: 'Old', data: {} }, { offset: 7, topic: 'game', name: 'New', data: {} }] } : { ok: true };
      },
    };
    const r = await reborn.resume(t);
    expect(r.missed.map((e) => e.name)).toEqual(['New']);
    await reborn.flush(t);
    expect(sent[0]).toEqual(['resume', { playerId: 'p', token: 't', lastOffset: 5 }]);
    expect(sent[1]).toEqual(['nightAction', expect.objectContaining({ requestId: 'r1', clientSeq: 4, kind: 'kill', targetId: 'p3' })]);
    expect(store.saved).toEqual(expect.objectContaining({ pending: undefined, lastOffset: 7 }));
  });

  it('UT-M8-03 client: several events of one entry share an offset and are all accepted once (RoleAssigned + WolfTeam)', () => {
    const s = new ClientSession('x', memStore({ name: 'x', playerId: 'p', token: 't', lastOffset: 3, clientSeq: 1 }), ids());
    expect(s.accept({ offset: 9, topic: 'player:p', name: 'RoleAssigned', data: 0 })).toBe(true);
    expect(s.accept({ offset: 9, topic: 'wolves', name: 'WolfTeam', data: 0 })).toBe(true);
    expect(s.accept({ offset: 9, topic: 'wolves', name: 'WolfTeam', data: 0 })).toBe(false);
    expect(s.accept({ offset: 8, topic: 'game', name: 'PlayerJoined', data: 0 })).toBe(false);
    expect(s.accept({ offset: 12, topic: 'game', name: 'NightResult', data: 0 })).toBe(true);
    expect(s.accept({ offset: 12, topic: 'player:p', name: 'SeerResult', data: 0 })).toBe(true);
    expect(s.s.lastOffset).toBe(12);
  });

  it('UT-M8-03 client: accept drops duplicates, keeps ClusterStatus (offset -1), and usage errors do not touch clientSeq', () => {
    const s = new ClientSession('x', memStore({ name: 'x', playerId: 'p', token: 't', lastOffset: 3, clientSeq: 1 }), ids());
    expect(s.accept({ offset: 3, topic: 'game', name: 'A', data: 0 })).toBe(false);
    expect(s.accept({ offset: -1, topic: 'game', name: 'ClusterStatus', data: 0 })).toBe(true);
    expect(s.accept({ offset: 4, topic: 'game', name: 'B', data: 0 })).toBe(true);
    expect(s.command('vote', () => 'p')).toBe('usage: vote <name>');
    expect(s.command('kill zed', () => null)).toBe('unknown player zed');
    expect(s.command('dance', () => null)).toBe('unknown command dance');
    expect(s.s.clientSeq).toBe(1);
  });

  it('UT-M8-03 client: a transient ack (TIMEOUT, NOT_READY, ...) keeps the command pending; a definite rejection clears it', async () => {
    const store = memStore({ name: 'an', playerId: 'p', token: 't', lastOffset: 0, clientSeq: 1 });
    const s = new ClientSession('an', store, ids());
    s.command('vote bob', () => 'p2');
    for (const reason of ['TIMEOUT', 'NOT_LEADER', 'NOT_READY', 'NO_RESULT']) {
      await expect(s.flush({ request: async () => ({ ok: false, reason }) })).rejects.toThrow(`transient ${reason}`);
      expect(store.saved!.pending).toEqual(expect.objectContaining({ event: 'castVote', payload: expect.objectContaining({ requestId: 'r1' }) }));
    }
    expect(await s.flush({ request: async () => ({ ok: false, reason: 'BAD_TARGET' }) })).toEqual({ ok: false, reason: 'BAD_TARGET' });
    expect(store.saved!.pending).toBeUndefined();
  });

  it('UT-M8-03 client: a refused resume reports the reason and returns no events', async () => {
    const s = new ClientSession('x', memStore({ name: 'x', playerId: 'p', token: 't', lastOffset: 0, clientSeq: 1 }), ids());
    expect(await s.resume({ request: async () => ({ ok: false, reason: 'BAD_TOKEN' }) })).toEqual({ ok: false, missed: [], reason: 'BAD_TOKEN' });
    expect(await new ClientSession('y', memStore(), ids()).resume({ request: async () => ({ ok: false }) })).toEqual({ ok: true, missed: [] });
  });
});
