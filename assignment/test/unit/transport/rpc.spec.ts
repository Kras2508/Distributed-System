import type { LogicalClock } from '../../../src/shared/ports/clock.port';
import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  Envelope,
  ForwardArgs,
  ForwardReply,
  NodeId,
  RequestVoteArgs,
  RequestVoteReply,
  WhoIsGMReply,
} from '../../../src/shared/types/envelope';
import { FaultInjector } from '../../../src/transport/fault-injector';
import { InMemoryNetwork, InMemoryTransport } from '../../../src/transport/in-memory-transport';
import {
  RpcClient,
  RpcServer,
  RpcTimeout,
  RpcTimeoutError,
  type TermGuard,
} from '../../../src/transport/rpc';
import { ElectionStub, ForwardStub, ReplicationStub } from '../../../src/transport/stubs';

function createFakeClock(initial = 0): LogicalClock & { ticks: number; receives: number[] } {
  let current = initial;
  const clock = {
    ticks: 0,
    receives: [] as number[],
    tick(): number {
      clock.ticks += 1;
      current += 1;
      return current;
    },
    onReceive(remote: number): number {
      clock.receives.push(remote);
      current = Math.max(current, remote) + 1;
      return current;
    },
    now(): number {
      return current;
    },
  };
  return clock;
}

describe('UT-M1-02 RpcClient, RpcServer & Typed Stubs', () => {
  let network: InMemoryNetwork;
  let transports: InMemoryTransport[];
  let clients: RpcClient[];

  beforeEach(() => {
    jest.useFakeTimers();
    network = new InMemoryNetwork(42);
    transports = [];
    clients = [];
  });

  afterEach(async () => {
    for (const client of clients) {
      client.close();
    }
    network.stopAll();
    for (const transport of transports) {
      await transport.stop();
    }
    jest.useRealTimers();
  });

  async function createNode(
    id: NodeId,
    options?: {
      term?: number;
      clockInitial?: number;
      onClientHigherTerm?: (term: number) => Promise<void> | void;
      onServerHigherTerm?: (term: number) => Promise<void> | void;
      faultInjector?: FaultInjector;
    },
  ): Promise<{
    transport: InMemoryTransport;
    clock: ReturnType<typeof createFakeClock>;
    client: RpcClient;
    server: RpcServer;
    setTerm: (t: number) => void;
    getTerm: () => number;
  }> {
    let term = options?.term ?? 1;
    const clock = createFakeClock(options?.clockInitial ?? 0);
    const transport = new InMemoryTransport(id, network, options?.faultInjector);
    await transport.start();
    transports.push(transport);

    const client = new RpcClient({
      selfId: id,
      transport,
      clock,
      getTerm: () => term,
      onHigherTerm: options?.onClientHigherTerm,
    });
    clients.push(client);

    const termGuard: TermGuard = {
      currentTerm: () => term,
      onHigherTerm: async (newTerm: number) => {
        if (options?.onServerHigherTerm) {
          await options.onServerHigherTerm(newTerm);
        }
        term = newTerm;
      },
    };

    const server = new RpcServer({
      selfId: id,
      transport,
      clock,
      termGuard,
    });

    return {
      transport,
      clock,
      client,
      server,
      setTerm: (t: number) => {
        term = t;
      },
      getTerm: () => term,
    };
  }

  it('UT-M1-02 matches concurrent out-of-order replies by replyTo and advances Lamport clock on tick and receive', async () => {
    const n1 = await createNode(1, { term: 3, clockInitial: 0 });
    const n2 = await createNode(2, { term: 3, clockInitial: 10 });

    const seenRequestIds: string[] = [];
    n2.server.register<{ seq: number }, { echo: number }>('WhoIsGM', async (_from, env) => {
      seenRequestIds.push(env.requestId);
      const delay = env.payload.seq === 1 ? 80 : 10;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
      return { echo: env.payload.seq };
    });

    const p1 = n1.client.call<{ seq: number }, { echo: number }>(2, 'WhoIsGM', { seq: 1 }, 500);
    const p2 = n1.client.call<{ seq: number }, { echo: number }>(2, 'WhoIsGM', { seq: 2 }, 500);

    // Advance enough for p2 (10ms) to finish before p1 (80ms)
    await jest.advanceTimersByTimeAsync(20);
    const res2 = await p2;
    expect(res2.payload).toEqual({ echo: 2 });
    expect(res2.replyTo).toBe('1-2');

    await jest.advanceTimersByTimeAsync(100);
    const res1 = await p1;
    expect(res1.payload).toEqual({ echo: 1 });
    expect(res1.replyTo).toBe('1-1');

    expect(seenRequestIds).toEqual(['1-1', '1-2']);
    expect(n1.clock.ticks).toBe(2);
    expect(n1.clock.receives).toHaveLength(2);
    expect(n1.clock.now()).toBeGreaterThan(10);
    expect(n2.clock.receives).toEqual([1, 2]);
  });

  it('UT-M1-02 rejects with RpcTimeoutError on expiry and silently ignores late or unknown replies', async () => {
    const fi2 = new FaultInjector({ selfId: 2, seed: 1 });
    const n1 = await createNode(1, { term: 2 });
    const n2 = await createNode(2, { term: 2, faultInjector: fi2 });

    n2.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({
      leaderId: 2,
      term: 2,
    }));

    // Delay node 2 beyond the client timeout so reply arrives late
    fi2.setDelay(200);
    const callPromise = n1.client.call<Record<string, never>, WhoIsGMReply>(2, 'WhoIsGM', {}, 50);

    const assertion = expect(callPromise).rejects.toThrow(RpcTimeoutError);
    await jest.advanceTimersByTimeAsync(50);
    await assertion;
    expect(RpcTimeout).toBe(RpcTimeoutError);

    // Now let the late reply arrive; should not throw or affect clock
    const clockBeforeLate = n1.clock.now();
    await jest.advanceTimersByTimeAsync(500);
    expect(n1.clock.now()).toBe(clockBeforeLate);

    // Unknown replyTo is also silently ignored
    n2.transport.send(1, {
      type: 'WhoIsGMReply',
      term: 2,
      lamport: 99,
      senderId: 2,
      requestId: '2-99',
      replyTo: '1-does-not-exist',
      payload: { leaderId: 2, term: 2 },
    });
    await jest.advanceTimersByTimeAsync(10);
    expect(n1.clock.now()).toBe(clockBeforeLate);
  });

  it('UT-M1-02 client awaits onHigherTerm when reply carries higher term and close rejects in-flight calls', async () => {
    const events: string[] = [];
    const n1 = await createNode(1, {
      term: 2,
      onClientHigherTerm: async (newTerm) => {
        await Promise.resolve();
        events.push(`client-term:${newTerm}`);
        n1.setTerm(newTerm);
      },
    });
    const n2 = await createNode(2, { term: 5 });

    n2.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({
      leaderId: 2,
      term: 5,
    }));

    const replyPromise = n1.client.call<Record<string, never>, WhoIsGMReply>(2, 'WhoIsGM', {}, 500);
    await jest.advanceTimersByTimeAsync(10);
    const replyEnv = await replyPromise;
    events.push(`resolved:${replyEnv.term}`);

    expect(events).toEqual(['client-term:5', 'resolved:5']);
    expect(n1.getTerm()).toBe(5);

    // In-flight call rejected on close(), and subsequent call/notify safely rejected/ignored
    n2.transport.stop();
    const inflight = n1.client.call(2, 'WhoIsGM', {}, 1000);
    n1.client.close();
    await expect(inflight).rejects.toThrow('RpcClient closed');
    await expect(n1.client.call(2, 'WhoIsGM', {}, 100)).rejects.toThrow('RpcClient is closed');
    n1.client.notify(2, 'WhoIsGM', {});
  });

  it('UT-M1-02 RpcClient notify sends one-way envelope without tracking pending reply', async () => {
    const n1 = await createNode(1, { term: 4 });
    const n2 = await createNode(2, { term: 4 });
    const received: Envelope[] = [];
    n2.transport.onMessage((_from, env) => received.push(env));

    n1.client.notify(2, 'AppendEntries', { leaderId: 1 });
    await jest.advanceTimersByTimeAsync(10);

    expect(received).toHaveLength(1);
    expect(received[0].type).toBe('AppendEntries');
    expect(received[0].term).toBe(4);
    expect(received[0].replyTo).toBeUndefined();
    expect(n1.clock.ticks).toBe(1);
  });

  it('UT-M1-02 RpcServer rejects stale RequestVote and AppendEntries without calling handler and returns currentTerm', async () => {
    const n1 = await createNode(1, { term: 2 });
    const n2 = await createNode(2, { term: 5 });

    const rvHandler = jest.fn<RequestVoteReply, [NodeId, Envelope<RequestVoteArgs>]>(() => ({
      granted: true,
    }));
    const aeHandler = jest.fn<AppendEntriesReply, [NodeId, Envelope<AppendEntriesArgs>]>(() => ({
      success: true,
      lastOffset: 10,
    }));
    n2.server.register('RequestVote', rvHandler);
    n2.server.register('AppendEntries', aeHandler);

    const rvPromise = n1.client.call<RequestVoteArgs, RequestVoteReply>(
      2,
      'RequestVote',
      { candidateId: 1, lastLogTerm: 2, lastLogOffset: 3 },
      500,
    );
    const aePromise = n1.client.call<AppendEntriesArgs, AppendEntriesReply>(
      2,
      'AppendEntries',
      { leaderId: 1, prevTerm: 2, prevOffset: 3, entries: [], commitOffset: 3 },
      500,
    );

    await jest.advanceTimersByTimeAsync(10);
    const rvReply = await rvPromise;
    const aeReply = await aePromise;

    expect(rvHandler).not.toHaveBeenCalled();
    expect(rvReply.term).toBe(5);
    expect(rvReply.payload).toEqual({ granted: false });

    expect(aeHandler).not.toHaveBeenCalled();
    expect(aeReply.term).toBe(5);
    expect(aeReply.payload).toEqual({ success: false, lastOffset: 0 });
  });

  it('UT-M1-02 RpcServer awaits onHigherTerm before invoking handler and allows non-fenced RPCs at lower term', async () => {
    const order: string[] = [];
    const n1 = await createNode(1, { term: 1 });
    const n2 = await createNode(2, {
      term: 4,
      onServerHigherTerm: async (newTerm) => {
        await Promise.resolve();
        order.push(`onHigherTerm:${newTerm}`);
      },
    });

    // Non-fenced Forward and WhoIsGM succeed even when sender term (1) < server term (4)
    n2.server.register<ForwardArgs, ForwardReply>('Forward', (_from, env) => {
      order.push(`forward:${env.term}`);
      return { ok: true, offset: 7 };
    });
    n2.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => {
      order.push('whois');
      return { leaderId: 2, term: n2.getTerm() };
    });
    n2.server.register<RequestVoteArgs, RequestVoteReply>('RequestVote', () => {
      order.push(`rv:${n2.getTerm()}`);
      return { granted: true };
    });

    const fwdPromise = n1.client.call<ForwardArgs, ForwardReply>(
      2,
      'Forward',
      { type: 'NoOp', requestId: 'req-1', payload: {} },
      500,
    );
    const whoPromise = n1.client.call<Record<string, never>, WhoIsGMReply>(2, 'WhoIsGM', {}, 500);

    await jest.advanceTimersByTimeAsync(10);
    expect((await fwdPromise).payload).toEqual({ ok: true, offset: 7 });
    expect((await whoPromise).payload).toEqual({ leaderId: 2, term: 4 });

    // Higher term on RequestVote awaits onHigherTerm before calling handler
    n1.setTerm(8);
    const rvPromise = n1.client.call<RequestVoteArgs, RequestVoteReply>(
      2,
      'RequestVote',
      { candidateId: 1, lastLogTerm: 4, lastLogOffset: 1 },
      500,
    );

    await jest.advanceTimersByTimeAsync(10);
    const rvRes = await rvPromise;

    expect(rvRes.term).toBe(8);
    expect(rvRes.payload).toEqual({ granted: true });
    expect(n2.getTerm()).toBe(8);
    expect(order).toEqual(['forward:1', 'whois', 'onHigherTerm:8', 'rv:8']);

    // Unsupported register type throws; unregistered message type is ignored without reply
    expect(() => n2.server.register('RequestVoteReply', () => ({}))).toThrow(
      'Unsupported RPC request type',
    );
    n1.client.notify(2, 'StatsPrepare', { txId: 'tx-1' });
    await jest.advanceTimersByTimeAsync(10);
  });

  it('UT-M1-02 ElectionStub and ReplicationStub return typed term and reply', async () => {
    const n1 = await createNode(1, { term: 3 });
    const n2 = await createNode(2, { term: 3 });

    n2.server.register<RequestVoteArgs, RequestVoteReply>('RequestVote', (_from, env) => ({
      granted: env.payload.candidateId === 1,
    }));
    n2.server.register<AppendEntriesArgs, AppendEntriesReply>('AppendEntries', (_from, env) => ({
      success: true,
      lastOffset: env.payload.prevOffset + env.payload.entries.length,
    }));

    const electionStub = new ElectionStub(n1.client, 200);
    const replicationStub = new ReplicationStub(n1.client, 200);

    const votePromise = electionStub.requestVote(2, {
      candidateId: 1,
      lastLogTerm: 3,
      lastLogOffset: 5,
    });
    const appendPromise = replicationStub.appendEntries(2, {
      leaderId: 1,
      prevTerm: 3,
      prevOffset: 5,
      entries: [{ type: 'NoOp', term: 3, offset: 6, payload: {} }],
      commitOffset: 5,
    });

    await jest.advanceTimersByTimeAsync(10);

    expect(await votePromise).toEqual({ term: 3, reply: { granted: true } });
    expect(await appendPromise).toEqual({
      term: 3,
      reply: { success: true, lastOffset: 6 },
    });
  });

  it('UT-M1-02 ForwardStub forward and whoIsGM succeed and convert timeouts without throwing', async () => {
    const fi2 = new FaultInjector({ selfId: 2, seed: 1 });
    const n1 = await createNode(1, { term: 2 });
    const n2 = await createNode(2, { term: 2, faultInjector: fi2 });

    n2.server.register<ForwardArgs, ForwardReply>('Forward', (_from, env) => ({
      ok: true,
      offset: 12,
      duplicate: env.payload.requestId === 'dup',
    }));
    n2.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({
      leaderId: 2,
      term: 2,
    }));

    const stub = new ForwardStub(n1.client);

    // Success cases
    const okForward = stub.forward(2, { type: 'NoOp', requestId: 'cmd-1', payload: {} }, 200);
    const okWho = stub.whoIsGM(2, 200);
    await jest.advanceTimersByTimeAsync(10);

    expect(await okForward).toEqual({ ok: true, offset: 12, duplicate: false });
    expect(await okWho).toEqual({ leaderId: 2, term: 2 });

    // Timeout cases never reject
    fi2.setDrop(100);
    const timeoutForward = stub.forward(2, { type: 'NoOp', requestId: 'cmd-2', payload: {} }, 50);
    const timeoutWho = stub.whoIsGM(2, 50);
    await jest.advanceTimersByTimeAsync(50);

    expect(await timeoutForward).toEqual({ ok: false, reason: 'TIMEOUT' });
    expect(await timeoutWho).toBeNull();

    // Non-timeout error (e.g., RpcClient closed) rethrows
    fi2.heal();
    const closedForward = stub.forward(2, { type: 'NoOp', requestId: 'cmd-3', payload: {} }, 500);
    const closedWho = stub.whoIsGM(2, 500);
    n1.client.close();
    await expect(closedForward).rejects.toThrow('RpcClient closed');
    await expect(closedWho).rejects.toThrow('RpcClient closed');
  });
});
