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
import { NotLeaderError } from '../../../src/shared/ports/action-log.port';
import { FaultInjector } from '../../../src/transport/fault-injector';
import { InMemoryNetwork, InMemoryTransport } from '../../../src/transport/in-memory-transport';
import {
  RequestIds as RequestIdsReexport,
  RpcClient,
  RpcServer as RpcServerReexport,
  RpcTimeout,
  RpcTimeoutError,
} from '../../../src/transport/rpc';
import { RequestIds } from '../../../src/transport/request-ids';
import { RpcServer, type TermGuard } from '../../../src/transport/rpc-server';
import { TermGate } from '../../../src/transport/term-gate';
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
      /** Runs inside the node's term raise (client replies and server requests alike), before the term is set. */
      onRaiseTerm?: (term: number) => Promise<void> | void;
      onHandlerError?: (err: unknown, env: Envelope) => void;
      faultInjector?: FaultInjector;
    },
  ): Promise<{
    transport: InMemoryTransport;
    clock: ReturnType<typeof createFakeClock>;
    client: RpcClient;
    server: RpcServer;
    setTerm: (t: number) => void;
    getTerm: () => number;
    termHistory: number[];
  }> {
    let term = options?.term ?? 1;
    const termHistory: number[] = [term];
    const clock = createFakeClock(options?.clockInitial ?? 0);
    const transport = new InMemoryTransport(id, network, options?.faultInjector);
    await transport.start();
    transports.push(transport);

    const termGuard: TermGuard = {
      currentTerm: () => term,
      onHigherTerm: async (newTerm: number) => {
        if (options?.onRaiseTerm) {
          await options.onRaiseTerm(newTerm);
        }
        term = newTerm;
        termHistory.push(newTerm);
      },
    };
    const termGate = new TermGate(termGuard);
    const requestIds = new RequestIds(id, 'a');

    const client = new RpcClient({
      selfId: id,
      transport,
      clock,
      termGate,
      requestIds,
    });
    clients.push(client);

    const server = new RpcServer({
      selfId: id,
      transport,
      clock,
      termGate,
      requestIds,
      onHandlerError: options?.onHandlerError,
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
      termHistory,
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
    expect(res2.replyTo).toBe('1-a-2');
    expect(res2.requestId).toBe('2-a-1');

    await jest.advanceTimersByTimeAsync(100);
    const res1 = await p1;
    expect(res1.payload).toEqual({ echo: 1 });
    expect(res1.replyTo).toBe('1-a-1');
    expect(res1.requestId).toBe('2-a-2');

    expect(seenRequestIds).toEqual(['1-a-1', '1-a-2']);
    expect(n1.clock.ticks).toBe(2);
    expect(n1.clock.receives).toHaveLength(2);
    expect(n1.clock.now()).toBeGreaterThan(10);
    expect(n2.clock.receives).toEqual([1, 2]);
  });

  it('UT-M1-02 rejects with RpcTimeoutError on expiry and drops late or unknown replies after a Lamport receive', async () => {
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
    expect(RpcServerReexport).toBe(RpcServer);
    expect(RequestIdsReexport).toBe(RequestIds);

    // The late reply arrives: nothing resolves or throws, but it still counts as a Lamport receive.
    const clockBeforeLate = n1.clock.now();
    const receivesBeforeLate = n1.clock.receives.length;
    await jest.advanceTimersByTimeAsync(500);
    expect(n1.clock.receives).toHaveLength(receivesBeforeLate + 1);
    expect(n1.clock.now()).toBe(Math.max(clockBeforeLate, n1.clock.receives[receivesBeforeLate]) + 1);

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
    await jest.advanceTimersByTimeAsync(300); // node 2 still sends with a 200 ms delay
    expect(n1.clock.receives[n1.clock.receives.length - 1]).toBe(99);
    expect(n1.clock.now()).toBe(100);
  });

  it('UT-M1-02 client raises the term through the TermGate before resolving a higher-term reply, and close rejects in-flight calls', async () => {
    const events: string[] = [];
    const n1 = await createNode(1, {
      term: 2,
      onRaiseTerm: async (newTerm) => {
        await Promise.resolve();
        events.push(`client-term:${newTerm}`);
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
      onRaiseTerm: async (newTerm) => {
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

  it('UT-M1-02 RpcServer answers a throwing handler instead of leaking the rejection', async () => {
    const errors: string[] = [];
    let failTermStep = false;
    const n1 = await createNode(1, { term: 3 });
    const n2 = await createNode(2, {
      term: 3,
      onHandlerError: (err, env) => errors.push(`${env.type}:${(err as Error).message}`),
      onRaiseTerm: () => {
        if (failTermStep) throw new Error('fsync failed');
      },
    });
    let forwardError: unknown = new NotLeaderError(5, 'NOT_LEADER');
    n2.server.register<ForwardArgs, ForwardReply>('Forward', () => {
      throw forwardError;
    });
    n2.server.register<RequestVoteArgs, RequestVoteReply>('RequestVote', async () => {
      throw new Error('vote store down');
    });
    n2.server.register<AppendEntriesArgs, AppendEntriesReply>('AppendEntries', () => {
      throw new Error('log store down');
    });
    const cmd: ForwardArgs = { type: 'NoOp', requestId: 'req-1', payload: {} };
    const settle = async <T>(p: Promise<T>): Promise<T> => {
      await jest.advanceTimersByTimeAsync(10);
      return p;
    };

    // A Forward hitting a node that just lost GM learns NOT_LEADER and the known leader, not a timeout.
    const notLeader = await settle(n1.client.call<ForwardArgs, ForwardReply>(2, 'Forward', cmd, 500));
    expect(notLeader.payload).toEqual({ ok: false, reason: 'NOT_LEADER', leaderId: 5 });
    forwardError = new NotLeaderError(null, 'NOT_READY');
    const notReady = await settle(n1.client.call<ForwardArgs, ForwardReply>(2, 'Forward', cmd, 500));
    expect(notReady.payload).toEqual({ ok: false, reason: 'NOT_READY', leaderId: null });
    // Any other Forward failure may come after the entry was appended: no final REJECTED, the caller
    // times out and retries with the same requestId (deduplicated by the GM).
    forwardError = new Error('disk full');
    const unknown = n1.client.call<ForwardArgs, ForwardReply>(2, 'Forward', cmd, 50);
    const unknownTimeout = expect(unknown).rejects.toThrow(RpcTimeoutError);
    await jest.advanceTimersByTimeAsync(60);
    await unknownTimeout;

    // A failing vote handler refuses the vote; a failing AppendEntries gets no reply (like a lost message).
    const rv = await settle(
      n1.client.call<RequestVoteArgs, RequestVoteReply>(2, 'RequestVote', { candidateId: 1, lastLogTerm: 3, lastLogOffset: 0 }, 500),
    );
    expect(rv.payload).toEqual({ granted: false });
    const ae = n1.client.call<AppendEntriesArgs, AppendEntriesReply>(
      2,
      'AppendEntries',
      { leaderId: 1, prevTerm: 0, prevOffset: 0, entries: [], commitOffset: 0 },
      50,
    );
    const aeTimeout = expect(ae).rejects.toThrow(RpcTimeoutError);
    await jest.advanceTimersByTimeAsync(60);
    await aeTimeout;

    // A failing term step (onHigherTerm) is handled the same way and does not block later requests.
    failTermStep = true;
    n1.setTerm(9);
    const rvHigher = await settle(
      n1.client.call<RequestVoteArgs, RequestVoteReply>(2, 'RequestVote', { candidateId: 1, lastLogTerm: 3, lastLogOffset: 0 }, 500),
    );
    expect(rvHigher.payload).toEqual({ granted: false });
    failTermStep = false;
    forwardError = new NotLeaderError(2, 'NOT_LEADER');
    const after = await settle(n1.client.call<ForwardArgs, ForwardReply>(2, 'Forward', cmd, 500));
    expect(after.payload).toEqual({ ok: false, reason: 'NOT_LEADER', leaderId: 2 });

    expect(errors).toEqual([
      'Forward:NOT_LEADER',
      'Forward:NOT_READY',
      'Forward:disk full',
      'RequestVote:vote store down',
      'AppendEntries:log store down',
      'RequestVote:fsync failed',
      'Forward:NOT_LEADER',
    ]);
  });

  it('UT-M1-02 RpcServer checks terms one request at a time so concurrent higher-term votes cannot double-grant', async () => {
    const raises: number[] = [];
    let votedFor: NodeId | null = 9;
    const n2 = await createNode(2, {
      term: 5,
      // Slow persistence: the new term becomes visible only 5 ms later (like an fsync), so the second
      // RequestVote arrives while the first is still raising the term.
      onRaiseTerm: async (newTerm) => {
        raises.push(newTerm);
        await new Promise((resolve) => setTimeout(resolve, 5));
        votedFor = null;
      },
    });
    n2.server.register<RequestVoteArgs, RequestVoteReply>('RequestVote', (_from, env) => {
      if (votedFor === null || votedFor === env.payload.candidateId) {
        votedFor = env.payload.candidateId;
        return { granted: true };
      }
      return { granted: false };
    });
    const c1 = await createNode(1, { term: 6 });
    const c3 = await createNode(3, { term: 6 });
    const ask = (c: typeof c1, id: NodeId) =>
      c.client.call<RequestVoteArgs, RequestVoteReply>(2, 'RequestVote', { candidateId: id, lastLogTerm: 5, lastLogOffset: 9 }, 500);

    const both = Promise.all([ask(c1, 1), ask(c3, 3)]);
    await jest.advanceTimersByTimeAsync(30);
    const [r1, r3] = await both;

    expect(raises).toEqual([6]);
    expect([r1.payload.granted, r3.payload.granted]).toEqual([true, false]);
    expect(votedFor).toBe(1);
    expect(n2.getTerm()).toBe(6);

    // A newer term followed by an older one: the older request sees the newer term and never rewinds it.
    c1.setTerm(8);
    c3.setTerm(7);
    const mixed = Promise.all([ask(c1, 1), ask(c3, 3)]);
    await jest.advanceTimersByTimeAsync(30);
    const [m1, m3] = await mixed;
    expect(raises).toEqual([6, 8]);
    expect(n2.getTerm()).toBe(8);
    expect(m1.payload.granted).toBe(true);
    expect(m3.term).toBe(8);
  });

  it('UT-M1-02 a vote reply carries the term the vote was decided in, even if a higher term arrives meanwhile', async () => {
    const decided: string[] = [];
    const n2 = await createNode(2, { term: 6 });
    // The vote handler persists votedFor (10 ms, like an fsync) before answering.
    n2.server.register<RequestVoteArgs, RequestVoteReply>('RequestVote', async (_from, env) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      decided.push(`${env.payload.candidateId}@${n2.getTerm()}`);
      return { granted: true };
    });
    const c1 = await createNode(1, { term: 6 });
    const c3 = await createNode(3, { term: 7 });
    const ask = (c: typeof c1, id: NodeId) =>
      c.client.call<RequestVoteArgs, RequestVoteReply>(2, 'RequestVote', { candidateId: id, lastLogTerm: 0, lastLogOffset: 0 }, 500);

    const first = ask(c1, 1);
    await jest.advanceTimersByTimeAsync(2); // c1's vote is being persisted when c3's term-7 request lands
    const second = ask(c3, 3);
    await jest.advanceTimersByTimeAsync(50);

    // c1's vote was decided at term 6 and says so; it is not passed off as a term-7 vote.
    expect(decided).toEqual(['1@6', '3@7']);
    expect((await first).term).toBe(6);
    expect((await second).term).toBe(7);
    expect(c1.getTerm()).toBe(6);
  });

  it('UT-M1-02 client and server raise the term through one TermGate, so overlapping raises never rewind it', async () => {
    // Raising to 7 persists slowly (20 ms), raising to 8 quickly (5 ms): without one shared queue the
    // 8 would land first and the late 7 would overwrite it.
    const n1 = await createNode(1, {
      term: 5,
      onRaiseTerm: (newTerm) => new Promise((resolve) => setTimeout(resolve, newTerm === 7 ? 20 : 5)),
    });
    const n3 = await createNode(3, { term: 7 });
    const n4 = await createNode(4, { term: 8 });
    n3.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({ leaderId: 3, term: 7 }));
    n1.server.register<RequestVoteArgs, RequestVoteReply>('RequestVote', () => ({ granted: true }));

    // Two term-7 replies arrive together (client side), then a term-8 RequestVote (server side).
    const replies = Promise.all([
      n1.client.call<Record<string, never>, WhoIsGMReply>(3, 'WhoIsGM', {}, 500),
      n1.client.call<Record<string, never>, WhoIsGMReply>(3, 'WhoIsGM', {}, 500),
    ]);
    await jest.advanceTimersByTimeAsync(1);
    const vote = n4.client.call<RequestVoteArgs, RequestVoteReply>(
      1,
      'RequestVote',
      { candidateId: 4, lastLogTerm: 0, lastLogOffset: 0 },
      500,
    );
    await jest.advanceTimersByTimeAsync(100);
    await replies;
    expect((await vote).payload).toEqual({ granted: true });

    expect(n1.termHistory).toEqual([5, 7, 8]);
    expect(n1.getTerm()).toBe(8);
  });

  it('UT-M1-02 a higher term in a late, notify() or unmatched reply still raises the term (FR-M3-05)', async () => {
    const fi4 = new FaultInjector({ selfId: 4, seed: 1 });
    const n1 = await createNode(1, { term: 3 });
    const n2 = await createNode(2, { term: 4 });
    const n3 = await createNode(3, { term: 2 });
    const n4 = await createNode(4, { term: 6, faultInjector: fi4 });
    n2.server.register<AppendEntriesArgs, AppendEntriesReply>('AppendEntries', () => ({ success: true, lastOffset: 0 }));
    n4.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({ leaderId: 4, term: 6 }));

    // notify() heartbeat: no pending call, but n2's term-4 reply (a stale-term rejection) still counts.
    n1.client.notify<AppendEntriesArgs>(2, 'AppendEntries', { leaderId: 1, prevTerm: 0, prevOffset: 0, entries: [], commitOffset: 0 });
    await jest.advanceTimersByTimeAsync(10);
    expect(n1.getTerm()).toBe(4);

    // A reply arriving after its call timed out: the payload is dropped, the term is not.
    fi4.setDelay(100);
    const late = n1.client.call<Record<string, never>, WhoIsGMReply>(4, 'WhoIsGM', {}, 20);
    const lateTimeout = expect(late).rejects.toThrow(RpcTimeoutError);
    await jest.advanceTimersByTimeAsync(30);
    await lateTimeout;
    expect(n1.getTerm()).toBe(4);
    await jest.advanceTimersByTimeAsync(200);
    expect(n1.getTerm()).toBe(6);

    // A reply that matches no call (wrong replyTo) with a higher term also raises it.
    n3.transport.send(1, {
      type: 'WhoIsGMReply',
      term: 9,
      lamport: 1,
      senderId: 3,
      requestId: '3-x-1',
      replyTo: '1-unknown',
      payload: { leaderId: 3, term: 9 },
    });
    await jest.advanceTimersByTimeAsync(10);
    expect(n1.termHistory).toEqual([3, 4, 6, 9]);
  });

  it('UT-M1-02 Stats 2PC requests from a lower term are dropped without reaching the handler', async () => {
    const n1 = await createNode(1, { term: 2 });
    const n2 = await createNode(2, { term: 5 });
    const prepared: number[] = [];
    n2.server.register<{ txId: string }, { ok: boolean }>('StatsPrepare', (_from, env) => {
      prepared.push(env.term);
      return { ok: true };
    });

    const stale = n1.client.call<{ txId: string }, { ok: boolean }>(2, 'StatsPrepare', { txId: 't1' }, 50);
    const staleTimeout = expect(stale).rejects.toThrow(RpcTimeoutError);
    await jest.advanceTimersByTimeAsync(60);
    await staleTimeout;
    expect(prepared).toEqual([]);

    n1.setTerm(5);
    const current = n1.client.call<{ txId: string }, { ok: boolean }>(2, 'StatsPrepare', { txId: 't2' }, 50);
    await jest.advanceTimersByTimeAsync(10);
    expect((await current).payload).toEqual({ ok: true });
    expect(prepared).toEqual([5]);
  });

  it('UT-M1-02 requests and replies of one node draw from one RequestIds: ${selfId}-${incarnation}-${seq}', async () => {
    const n1 = await createNode(1, { term: 1 });
    const n2 = await createNode(2, { term: 1 });
    n1.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({ leaderId: 1, term: 1 }));
    n2.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', () => ({ leaderId: 2, term: 1 }));

    const first = n1.client.call<Record<string, never>, WhoIsGMReply>(2, 'WhoIsGM', {}, 500);
    await jest.advanceTimersByTimeAsync(10);
    expect((await first).requestId).toBe('2-a-1'); // n2's reply
    const second = n2.client.call<Record<string, never>, WhoIsGMReply>(1, 'WhoIsGM', {}, 500);
    await jest.advanceTimersByTimeAsync(10);
    const reply = await second;
    expect(reply.replyTo).toBe('2-a-2'); // n2's next request continues the same sequence
    expect(reply.requestId).toBe('1-a-2'); // n1 sent request 1-a-1 before

    // Default incarnation: start time in base 36, so a restarted node does not repeat earlier ids.
    jest.setSystemTime(new Date('2026-12-09T00:00:00Z'));
    const fresh = new RequestIds(3);
    const incarnation = Date.now().toString(36);
    expect([fresh.next(), fresh.next()]).toEqual([`3-${incarnation}-1`, `3-${incarnation}-2`]);
  });

  it('UT-M1-02 a call settles only on the callee\'s reply of the expected type', async () => {
    const n1 = await createNode(1, { term: 2 });
    const n2 = await createNode(2, { term: 2 });
    const n3 = await createNode(3, { term: 2 });
    let release!: () => void;
    let seenRequestId = '';
    n2.server.register<Record<string, never>, WhoIsGMReply>('WhoIsGM', async (_from, env) => {
      seenRequestId = env.requestId;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { leaderId: 2, term: 2 };
    });

    let settled = false;
    const call = n1.client.call<Record<string, never>, WhoIsGMReply>(2, 'WhoIsGM', {}, 500).then((env) => {
      settled = true;
      return env;
    });
    await jest.advanceTimersByTimeAsync(5);
    expect(seenRequestId).toBe('1-a-1');

    const forged = (from: NodeId, type: Envelope['type'], via: typeof n2): void =>
      via.transport.send(1, {
        type,
        term: 2,
        lamport: 50,
        senderId: from,
        requestId: `${from}-x-1`,
        replyTo: seenRequestId,
        payload: { leaderId: from, term: 2 },
      });
    forged(3, 'WhoIsGMReply', n3); // right replyTo, wrong peer
    forged(2, 'ForwardReply', n2); // right peer, wrong reply type
    await jest.advanceTimersByTimeAsync(5);
    expect(settled).toBe(false);

    release();
    await jest.advanceTimersByTimeAsync(5);
    expect((await call).payload).toEqual({ leaderId: 2, term: 2 });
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

    // ForwardPort: never rejects. Other failures (here the client closing mid-call) read like a timeout.
    fi2.heal();
    const closedForward = stub.forward(2, { type: 'NoOp', requestId: 'cmd-3', payload: {} }, 500);
    const closedWho = stub.whoIsGM(2, 500);
    n1.client.close();
    expect(await closedForward).toEqual({ ok: false, reason: 'TIMEOUT' });
    expect(await closedWho).toBeNull();
    expect(await stub.forward(2, { type: 'NoOp', requestId: 'cmd-4', payload: {} }, 500)).toEqual({
      ok: false,
      reason: 'TIMEOUT',
    });
  });
});
