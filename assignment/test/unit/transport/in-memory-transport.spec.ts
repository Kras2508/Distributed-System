import { FaultInjector } from '../../../src/transport/fault-injector';
import { InMemoryNetwork, InMemoryTransport } from '../../../src/transport/in-memory-transport';
import type { Envelope, NodeId } from '../../../src/shared/types/envelope';

function makeEnvelope(senderId: NodeId, seq: number, payload: unknown = { seq }): Envelope {
  return {
    type: 'AppendEntries',
    term: 1,
    lamport: seq,
    senderId,
    requestId: `${senderId}-${seq}`,
    payload,
  };
}

async function createCluster(
  seed = 1,
  injectors: Partial<Record<NodeId, FaultInjector>> = {},
): Promise<{
  network: InMemoryNetwork;
  transports: Map<NodeId, InMemoryTransport>;
  received: Map<NodeId, Array<{ from: NodeId; env: Envelope }>>;
}> {
  const network = new InMemoryNetwork(seed);
  const transports = new Map<NodeId, InMemoryTransport>();
  const received = new Map<NodeId, Array<{ from: NodeId; env: Envelope }>>();

  for (const id of [1, 2, 3, 4, 5]) {
    const transport = new InMemoryTransport(id, network, injectors[id]);
    const inbox: Array<{ from: NodeId; env: Envelope }> = [];
    transport.onMessage((from, env) => inbox.push({ from, env }));
    await transport.start();
    transports.set(id, transport);
    received.set(id, inbox);
  }

  return { network, transports, received };
}

describe('UT-M1-03 InMemoryNetwork & InMemoryTransport', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('UT-M1-03 5-node setup delivers envelopes cleanly and isolates payload mutations after send', async () => {
    const { transports, received } = await createCluster(1);
    const mutablePayload = { entries: ['a', 'b'], nested: { count: 1 } };
    const env = makeEnvelope(1, 1, mutablePayload);

    transports.get(1)!.send(2, env);
    transports.get(3)!.send(5, makeEnvelope(3, 2, { ok: true }));

    // Mutate original payload immediately after send(); delivered copy must remain isolated.
    mutablePayload.entries.push('mutated');
    mutablePayload.nested.count = 999;

    jest.runAllTimers();

    expect(received.get(2)).toHaveLength(1);
    expect(received.get(2)![0].from).toBe(1);
    expect(received.get(2)![0].env.payload).toEqual({
      entries: ['a', 'b'],
      nested: { count: 1 },
    });

    expect(received.get(5)).toHaveLength(1);
    expect(received.get(5)![0].from).toBe(3);
    expect(received.get(5)![0].env.payload).toEqual({ ok: true });
  });

  it('UT-M1-03 setDrop(100) drops all, setDrop(0) delivers all, and same seed reproduces setDrop(50) pattern', async () => {
    const c1 = await createCluster(777);
    c1.network.setDrop(100);
    for (let i = 1; i <= 30; i++) {
      c1.transports.get(1)!.send(2, makeEnvelope(1, i));
    }
    jest.runAllTimers();
    expect(c1.received.get(2)).toHaveLength(0);

    c1.network.setDrop(0);
    for (let i = 31; i <= 40; i++) {
      c1.transports.get(1)!.send(2, makeEnvelope(1, i));
    }
    jest.runAllTimers();
    expect(c1.received.get(2)).toHaveLength(10);

    const runWithSeed = async (seed: number): Promise<string[]> => {
      const cluster = await createCluster(seed);
      cluster.network.setDrop(50);
      for (let i = 1; i <= 40; i++) {
        cluster.transports.get(1)!.send(2, makeEnvelope(1, i));
      }
      jest.runAllTimers();
      return cluster.received.get(2)!.map((m) => m.env.requestId);
    };

    const patternA = await runWithSeed(2025);
    const patternB = await runWithSeed(2025);
    expect(patternA).toEqual(patternB);
    expect(patternA.length).toBeGreaterThan(5);
    expect(patternA.length).toBeLessThan(35);
  });

  it('UT-M1-03 partition blocks cross-group both ways while allowing intra-group, and heal restores delivery', async () => {
    const fi1 = new FaultInjector({ selfId: 1, seed: 10 });
    fi1.setDrop(100);
    const { network, transports, received } = await createCluster(1, { 1: fi1 });

    // Clear per-node injector first via heal, then apply partition and test intra vs cross group
    network.heal();
    network.partition([
      [1, 2],
      [3, 4, 5],
    ]);

    // Intra-group deliveries succeed
    transports.get(1)!.send(2, makeEnvelope(1, 1));
    transports.get(2)!.send(1, makeEnvelope(2, 2));
    transports.get(3)!.send(5, makeEnvelope(3, 3));
    transports.get(1)!.send(1, makeEnvelope(1, 4)); // loopback allowed

    // Cross-group deliveries blocked in both directions
    transports.get(1)!.send(3, makeEnvelope(1, 5));
    transports.get(4)!.send(2, makeEnvelope(4, 6));

    jest.runAllTimers();

    expect(received.get(2)!.map((m) => m.env.requestId)).toEqual(['1-1']);
    expect(received.get(1)!.map((m) => m.env.requestId)).toEqual(['2-2', '1-4']);
    expect(received.get(5)!.map((m) => m.env.requestId)).toEqual(['3-3']);
    expect(received.get(3)).toHaveLength(0);

    // Apply per-node fault + network delay, then verify heal() clears everything
    fi1.setDrop(100);
    network.setDelay(25);
    network.heal();

    transports.get(1)!.send(3, makeEnvelope(1, 7));
    transports.get(4)!.send(2, makeEnvelope(4, 8));
    jest.advanceTimersByTime(0);

    expect(received.get(3)!.map((m) => m.env.requestId)).toEqual(['1-7']);
    expect(received.get(2)!.map((m) => m.env.requestId)).toEqual(['1-1', '4-8']);
  });

  it('UT-M1-03 setDelay(50) delivers only after 50ms, stop drops in-flight and outgoing, and FaultInjector integrates cleanly', async () => {
    const fiSender = new FaultInjector({ selfId: 1, seed: 5 });
    const fiReceiver = new FaultInjector({ selfId: 2, seed: 6 });
    const { network, transports, received } = await createCluster(1, {
      1: fiSender,
      2: fiReceiver,
    });

    network.setDelay(50);
    transports.get(1)!.send(2, makeEnvelope(1, 1));

    jest.advanceTimersByTime(49);
    expect(received.get(2)).toHaveLength(0);

    jest.advanceTimersByTime(1);
    expect(received.get(2)).toHaveLength(1);
    expect(received.get(2)![0].env.requestId).toBe('1-1');

    // Stopping target drops in-flight message
    transports.get(1)!.send(2, makeEnvelope(1, 2));
    await transports.get(2)!.stop();
    expect(transports.get(2)!.isStarted()).toBe(false);
    jest.advanceTimersByTime(50);
    expect(received.get(2)).toHaveLength(1);

    // Outgoing send from stopped transport is dropped
    await transports.get(1)!.stop();
    transports.get(1)!.send(3, makeEnvelope(1, 3));
    jest.advanceTimersByTime(50);
    expect(received.get(3)).toHaveLength(0);

    // Direct receive() while stopped is ignored; restart restores
    transports.get(2)!.receive(1, makeEnvelope(1, 99));
    expect(received.get(2)).toHaveLength(1);
    await transports.get(1)!.start();
    await transports.get(2)!.start();

    // Combine network delay (50) + sender delay (20) + receiver delay (30) = 100ms
    fiSender.setDelay(20);
    fiReceiver.setDelay(30);
    transports.get(1)!.send(2, makeEnvelope(1, 4));

    jest.advanceTimersByTime(99);
    expect(received.get(2)).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(received.get(2)).toHaveLength(2);
    expect(received.get(2)![1].env.requestId).toBe('1-4');

    // Sender or receiver faultInjector returning null drops message
    fiSender.setDrop(100);
    transports.get(1)!.send(2, makeEnvelope(1, 5));
    jest.runAllTimers();
    expect(received.get(2)).toHaveLength(2);

    fiSender.heal();
    fiReceiver.setDrop(100);
    transports.get(1)!.send(2, makeEnvelope(1, 6));
    jest.runAllTimers();
    expect(received.get(2)).toHaveLength(2);
  });

  it('UT-M1-03 multiple onMessage listeners both receive messages and invalid drop/delay throw RangeError', async () => {
    const { network, transports } = await createCluster(1);
    const secondListenerCalls: Envelope[] = [];
    const thirdListenerCalls: Envelope[] = [];

    transports.get(2)!.onMessage((_from, env) => secondListenerCalls.push(env));
    transports.get(2)!.onMessage((_from, env) => thirdListenerCalls.push(env));

    transports.get(1)!.send(2, makeEnvelope(1, 10));
    jest.runAllTimers();

    expect(secondListenerCalls.map((e) => e.requestId)).toEqual(['1-10']);
    expect(thirdListenerCalls.map((e) => e.requestId)).toEqual(['1-10']);

    expect(() => network.setDrop(-1)).toThrow(RangeError);
    expect(() => network.setDrop(101)).toThrow(RangeError);
    expect(() => network.setDrop(Number.NaN)).toThrow(RangeError);
    expect(() => network.setDrop(Number.POSITIVE_INFINITY)).toThrow(RangeError);

    expect(() => network.setDelay(-1)).toThrow(RangeError);
    expect(() => network.setDelay(Number.NaN)).toThrow(RangeError);
    expect(() => network.setDelay(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('UT-M1-03 stopAll cancels pending timers, unregister drops delivery, and custom scheduler is supported', async () => {
    const { network, transports, received } = await createCluster(1);
    network.setDelay(100);

    transports.get(1)!.send(2, makeEnvelope(1, 1));
    transports.get(1)!.send(3, makeEnvelope(1, 2));
    network.stopAll();
    jest.advanceTimersByTime(200);
    expect(received.get(2)).toHaveLength(0);
    expect(received.get(3)).toHaveLength(0);

    // Unregistered node cannot receive in-flight or new messages
    transports.get(1)!.send(4, makeEnvelope(1, 3));
    network.unregister(4);
    jest.advanceTimersByTime(100);
    expect(received.get(4)).toHaveLength(0);

    transports.get(1)!.send(4, makeEnvelope(1, 4));
    jest.advanceTimersByTime(100);
    expect(received.get(4)).toHaveLength(0);

    // Custom scheduler that defers callbacks works cleanly
    const scheduled: Array<{ cb: () => void; ms: number }> = [];
    let cleared = 0;
    const customNet = new InMemoryNetwork(1, {
      scheduler: {
        setTimeout: (cb, ms) => {
          const id = scheduled.length + 1;
          scheduled.push({ cb, ms });
          return id;
        },
        clearTimeout: () => {
          cleared += 1;
        },
      },
    });
    const n1 = new InMemoryTransport(1, customNet);
    const n2 = new InMemoryTransport(2, customNet);
    const n2Inbox: Envelope[] = [];
    n2.onMessage((_from, env) => n2Inbox.push(env));
    await n1.start();
    await n2.start();

    customNet.setDelay(42);
    n1.send(2, makeEnvelope(1, 11));
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].ms).toBe(42);
    expect(n2Inbox).toHaveLength(0);

    scheduled[0].cb();
    expect(n2Inbox.map((e) => e.requestId)).toEqual(['1-11']);

    n1.send(2, makeEnvelope(1, 12));
    customNet.stopAll();
    expect(cleared).toBe(1);

    // A scheduler that runs the callback synchronously delivers at once and leaves no pending timer.
    let syncCleared = 0;
    const syncNet = new InMemoryNetwork(1, {
      scheduler: {
        setTimeout: (cb) => {
          cb();
          return 'sync-handle';
        },
        clearTimeout: () => {
          syncCleared += 1;
        },
      },
    });
    const s1 = new InMemoryTransport(1, syncNet);
    const s2 = new InMemoryTransport(2, syncNet);
    const s2Inbox: Envelope[] = [];
    s2.onMessage((_from, env) => s2Inbox.push(env));
    await s1.start();
    await s2.start();
    s1.send(2, makeEnvelope(1, 21));
    expect(s2Inbox.map((e) => e.requestId)).toEqual(['1-21']);
    syncNet.stopAll();
    expect(syncCleared).toBe(0);
  });

  it('UT-M1-03 stop() then start() during a delay still drops messages that were in flight', async () => {
    const network = new InMemoryNetwork(7);
    const t1 = new InMemoryTransport(1, network);
    const t2 = new InMemoryTransport(2, network);
    const inbox: Envelope[] = [];
    t2.onMessage((_from, env) => inbox.push(env));
    await t1.start();
    await t2.start();
    network.setDelay(100);

    t1.send(2, makeEnvelope(1, 1));
    jest.advanceTimersByTime(10);
    await t2.stop();
    await t2.start();
    t1.send(2, makeEnvelope(1, 2));
    jest.advanceTimersByTime(200);

    // Only the message sent to the new run arrives; the one in flight across the restart is lost.
    expect(inbox.map((e) => e.requestId)).toEqual(['1-2']);
    network.stopAll();
  });

  it('UT-M1-03 a second transport for a node id is rejected unless the first was started and stopped; a stopped one can be replaced (restart) and then no longer sends as that id', async () => {
    const network = new InMemoryNetwork(7);
    const t1 = new InMemoryTransport(1, network);
    const t2 = new InMemoryTransport(2, network);
    // Two transports built for one id before either started: a config mistake, not a restart.
    expect(() => new InMemoryTransport(1, network)).toThrow('node 1 is already registered with a transport that has not been stopped');
    await t1.start();
    await t2.start();
    expect(() => new InMemoryTransport(2, network)).toThrow('node 2 is already registered with a transport that has not been stopped');

    await t2.stop();
    const t2b = new InMemoryTransport(2, network);
    const inbox: Envelope[] = [];
    t2b.onMessage((_from, env) => inbox.push(env));
    await t2b.start();
    t1.send(2, makeEnvelope(1, 3));
    jest.advanceTimersByTime(10);
    expect(inbox.map((e) => e.requestId)).toEqual(['1-3']);

    // The replaced t2, started again, no longer sends as node 2; only t2b does.
    const inbox1: Envelope[] = [];
    t1.onMessage((_from, env) => inbox1.push(env));
    await t2.start();
    t2.send(1, makeEnvelope(2, 4));
    t2b.send(1, makeEnvelope(2, 5));
    jest.advanceTimersByTime(10);
    expect(inbox1.map((e) => e.requestId)).toEqual(['2-5']);
    network.stopAll();
  });
});
