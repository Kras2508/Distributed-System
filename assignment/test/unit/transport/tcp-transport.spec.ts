import * as net from 'node:net';
import type { Envelope, NodeId } from '../../../src/shared/types/envelope';
import { LengthPrefixCodec, MAX_FRAME_BYTES } from '../../../src/transport/codec';
import { FaultInjector } from '../../../src/transport/fault-injector';
import { TcpTransport } from '../../../src/transport/tcp-transport';

function makeEnvelope(senderId: NodeId, seq: number, overrides: Partial<Envelope> = {}): Envelope {
  return {
    type: 'AppendEntries',
    term: 2,
    lamport: seq,
    senderId,
    requestId: `${senderId}-${seq}`,
    payload: { seq, note: `msg-${senderId}-${seq}` },
    ...overrides,
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4000, intervalMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

describe('UT-M1-04 TcpTransport', () => {
  const transports: TcpTransport[] = [];
  const rawSockets: net.Socket[] = [];

  function track(t: TcpTransport): TcpTransport {
    transports.push(t);
    return t;
  }

  afterEach(async () => {
    while (rawSockets.length > 0) {
      const s = rawSockets.pop();
      s?.destroy();
    }
    while (transports.length > 0) {
      const t = transports.pop();
      if (t) {
        await t.stop();
      }
    }
  });

  /**
   * For tests where the peer binds its port only later (it starts offline): the port is probed on 0 and released,
   * so another process may take it before the peer binds. Then the whole scenario reruns on a newly probed port
   * (the transports of the failed attempt are stopped first); any other error fails the test.
   */
  async function withProbedPort(run: (port: number) => Promise<void>): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const mark = transports.length;
      try {
        return await run(await allocateEphemeralPort());
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || attempt >= 5) throw err;
        await Promise.all(transports.splice(mark).map((t) => t.stop()));
      }
    }
  }

  async function allocateEphemeralPort(): Promise<number> {
    const probe = new TcpTransport({
      selfId: 99,
      rpcPort: 0,
      peers: [],
      faultInjector: new FaultInjector({ selfId: 99 }),
    });
    await probe.start();
    const port = probe.boundPort();
    await probe.stop();
    return port;
  }

  async function createPair(options?: {
    fiA?: FaultInjector;
    fiB?: FaultInjector;
    initialBackoffMs?: number;
    maxBackoffMs?: number;
  }): Promise<{
    a: TcpTransport;
    b: TcpTransport;
    portA: number;
    portB: number;
    fiA: FaultInjector;
    fiB: FaultInjector;
  }> {
    const fiA = options?.fiA ?? new FaultInjector({ selfId: 1 });
    const fiB = options?.fiB ?? new FaultInjector({ selfId: 2 });
    for (let attempt = 1; ; attempt++) {
      try {
        return await createPairOnce(fiA, fiB, options);
      } catch (err) {
        // Another process may grab the probed port between release and re-bind; retry with a new one.
        if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || attempt >= 5) throw err;
      }
    }
  }

  async function createPairOnce(
    fiA: FaultInjector,
    fiB: FaultInjector,
    options?: { initialBackoffMs?: number; maxBackoffMs?: number },
  ): Promise<{ a: TcpTransport; b: TcpTransport; portA: number; portB: number; fiA: FaultInjector; fiB: FaultInjector }> {
    const portB = await allocateEphemeralPort();

    const a = track(
      new TcpTransport({
        selfId: 1,
        rpcPort: 0,
        peers: [
          { id: 1, host: '127.0.0.1', rpcPort: 1 },
          { id: 2, host: '127.0.0.1', rpcPort: portB },
        ],
        faultInjector: fiA,
        initialBackoffMs: options?.initialBackoffMs ?? 20,
        maxBackoffMs: options?.maxBackoffMs ?? 100,
      }),
    );
    await a.start();
    const portA = a.boundPort();

    const b = track(
      new TcpTransport({
        selfId: 2,
        rpcPort: portB,
        peers: [{ id: 1, host: '127.0.0.1', rpcPort: portA }],
        faultInjector: fiB,
        initialBackoffMs: options?.initialBackoffMs ?? 20,
        maxBackoffMs: options?.maxBackoffMs ?? 100,
      }),
    );
    try {
      await b.start();
    } catch (err) {
      await a.stop();
      throw err;
    }
    // Both directions connected, so tests never race the initial handshake.
    await waitUntil(() => a.isConnected(2) && b.isConnected(1));
    return { a, b, portA, portB, fiA, fiB };
  }

  it('UT-M1-04 two TcpTransport instances send 1,000+ envelopes bidirectionally with zero loss and intact payloads', async () => {
    const { a, b } = await createPair();
    const receivedByA: Array<{ from: NodeId; env: Envelope }> = [];
    const receivedByB: Array<{ from: NodeId; env: Envelope }> = [];

    a.onMessage((from, env) => receivedByA.push({ from, env }));
    b.onMessage((from, env) => receivedByB.push({ from, env }));

    const perDirection = 1000;
    const expectedAtoB: Envelope[] = [];
    const expectedBtoA: Envelope[] = [];

    for (let i = 1; i <= perDirection; i++) {
      const envA = makeEnvelope(1, i);
      const envB = makeEnvelope(2, i, { type: 'AppendEntriesReply' });
      expectedAtoB.push(envA);
      expectedBtoA.push(envB);
      a.send(2, envA);
      b.send(1, envB);
    }

    await waitUntil(() => receivedByB.length === perDirection && receivedByA.length === perDirection);

    expect(receivedByB).toHaveLength(perDirection);
    expect(receivedByA).toHaveLength(perDirection);
    expect(receivedByB.every((item) => item.from === 1)).toBe(true);
    expect(receivedByA.every((item) => item.from === 2)).toBe(true);
    expect(receivedByB.map((item) => item.env)).toEqual(expectedAtoB);
    expect(receivedByA.map((item) => item.env)).toEqual(expectedBtoA);
  });

  it('UT-M1-04 reconnects and flushes queued frames when peer disconnects or restarts on same port', async () => {
    const fiA = new FaultInjector({ selfId: 1 });
    const fiB = new FaultInjector({ selfId: 2 });
    await withProbedPort(async (portB) => {
      const reconnects: number[] = [];

      // Start sender before peer is listening so initial connect hits ECONNREFUSED and enters backoff.
      const a = track(
        new TcpTransport({
          selfId: 1,
          rpcPort: 0,
          peers: [{ id: 2, host: '127.0.0.1', rpcPort: portB }],
          faultInjector: fiA,
          initialBackoffMs: 20,
          maxBackoffMs: 80,
          onReconnectScheduled: (_peer, delayMs) => reconnects.push(delayMs),
        }),
      );
      await a.start();
      const portA = a.boundPort();

      // Queue a message while peer is offline, after the first connect attempt has failed.
      await waitUntil(() => reconnects.length >= 1);
      const queuedBeforeStart = makeEnvelope(1, 1);
      a.send(2, queuedBeforeStart);

      const receivedFirst: Envelope[] = [];
      const b1 = track(
        new TcpTransport({
          selfId: 2,
          rpcPort: portB,
          peers: [{ id: 1, host: '127.0.0.1', rpcPort: portA }],
          faultInjector: fiB,
          initialBackoffMs: 20,
          maxBackoffMs: 80,
        }),
      );
      b1.onMessage((_from, env) => receivedFirst.push(env));
      await b1.start();

      await waitUntil(() => receivedFirst.length === 1);
      expect(receivedFirst[0]).toEqual(queuedBeforeStart);

      // Stop peer B, wait until A has seen the disconnect, send while B is down, then restart B on the same port.
      await b1.stop();
      await waitUntil(() => !a.isConnected(2));

      const sentDuringOutage = makeEnvelope(1, 2);
      a.send(2, sentDuringOutage);

      const receivedAfterRestart: Envelope[] = [];
      const b2 = track(
        new TcpTransport({
          selfId: 2,
          rpcPort: portB,
          peers: [{ id: 1, host: '127.0.0.1', rpcPort: portA }],
          faultInjector: fiB,
          initialBackoffMs: 20,
          maxBackoffMs: 80,
        }),
      );
      b2.onMessage((_from, env) => receivedAfterRestart.push(env));
      await b2.start();

      const sentAfterRestart = makeEnvelope(1, 3);
      await waitUntil(() => receivedAfterRestart.length >= 1);
      a.send(2, sentAfterRestart);

      await waitUntil(() => receivedAfterRestart.length === 2);
      expect(receivedAfterRestart).toEqual([sentDuringOutage, sentAfterRestart]);
    });
  });

  it('UT-M1-04 FaultInjector blocks on send and receive and delays delivery with setDelay', async () => {
    const { a, b, fiA, fiB } = await createPair();
    const receivedByB: Envelope[] = [];
    b.onMessage((_from, env) => receivedByB.push(env));

    // Each blocked message is followed, after heal(), by a sentinel on the same TCP stream. TCP keeps
    // order, so once the sentinel arrives the blocked message would have arrived too had it been sent.
    // Count B's receive-side decisions so a receive-side block is only healed after B has judged the message.
    let bDecisions = 0;
    const decideB = fiB.decide.bind(fiB);
    fiB.decide = (from, to) => {
      bDecisions += 1;
      return decideB(from, to);
    };
    let seq = 0;
    const expectBlocked = async (block: () => void, side: 'send' | 'receive'): Promise<void> => {
      block();
      const before = bDecisions;
      a.send(2, makeEnvelope(1, ++seq, { requestId: 'blocked' }));
      if (side === 'receive') await waitUntil(() => bDecisions > before);
      fiA.heal();
      fiB.heal();
      const sentinelId = `sentinel-${++seq}`;
      a.send(2, makeEnvelope(1, seq, { requestId: sentinelId }));
      await waitUntil(() => receivedByB.some((e) => e.requestId === sentinelId));
    };

    await expectBlocked(() => fiA.setDrop(100), 'send'); // send-side drop
    await expectBlocked(() => fiA.partition([1]), 'send'); // send-side partition
    await expectBlocked(() => fiB.setDrop(100), 'receive'); // receive-side drop
    await expectBlocked(() => fiB.partition([2]), 'receive'); // receive-side partition
    expect(receivedByB.map((e) => e.requestId)).toEqual(['sentinel-2', 'sentinel-4', 'sentinel-6', 'sentinel-8']);
    receivedByB.length = 0;

    // Heal both and apply delay on both send and receive
    fiB.heal();
    fiA.setDelay(35);
    fiB.setDelay(35);
    const startMs = Date.now();
    const delayedEnv = makeEnvelope(1, 100);
    a.send(2, delayedEnv);

    await waitUntil(() => receivedByB.length === 1);
    const elapsedMs = Date.now() - startMs;
    expect(receivedByB).toEqual([delayedEnv]);
    expect(elapsedMs).toBeGreaterThanOrEqual(50);

    // Pending delay timers are cleared cleanly on stop()
    a.send(2, makeEnvelope(1, 101));
    await a.stop();
    await b.stop();
    await sleep(90);
    expect(receivedByB).toHaveLength(1);
  });

  it('UT-M1-04 delivers to multiple onMessage listeners, skips a malformed frame body but keeps the connection, and drops a connection whose length prefix is broken', async () => {
    const { a, b, portB } = await createPair();
    const listener1: Array<{ from: NodeId; env: Envelope }> = [];
    const listener2: Array<{ from: NodeId; env: Envelope }> = [];

    b.onMessage((from, env) => listener1.push({ from, env }));
    b.onMessage((from, env) => listener2.push({ from, env }));

    // A bad frame body between two good ones: the good ones are delivered and the connection stays open.
    const frameOf = (body: string): Buffer => {
      const bytes = Buffer.from(body, 'utf8');
      const frame = Buffer.allocUnsafe(4 + bytes.length);
      frame.writeUInt32BE(bytes.length, 0);
      bytes.copy(frame, 4);
      return frame;
    };
    const before = makeEnvelope(1, 70, { type: 'RequestVote' });
    const after = makeEnvelope(1, 71, { type: 'RequestVote' });
    const later = makeEnvelope(1, 72, { type: 'RequestVote' });
    const badJsonClient = net.createConnection({ host: '127.0.0.1', port: portB });
    rawSockets.push(badJsonClient);
    let badJsonClosed = false;
    badJsonClient.on('close', () => (badJsonClosed = true));
    badJsonClient.on('error', () => undefined);
    await new Promise<void>((resolve) => badJsonClient.once('connect', () => resolve()));
    badJsonClient.write(Buffer.concat([frameOf(JSON.stringify(before)), frameOf('{not-valid-json'), frameOf(JSON.stringify(after))]));
    await waitUntil(() => listener1.length === 2);
    badJsonClient.write(frameOf(JSON.stringify(later)));
    await waitUntil(() => listener1.length === 3);
    expect(listener1.map((m) => m.env)).toEqual([before, after, later]);
    expect(badJsonClosed).toBe(false);
    listener1.length = 0;
    listener2.length = 0;

    // Raw TCP client sends oversized frame header
    const oversizedClient = net.createConnection({ host: '127.0.0.1', port: portB });
    rawSockets.push(oversizedClient);
    await new Promise<void>((resolve) => {
      oversizedClient.once('connect', () => {
        const header = Buffer.allocUnsafe(4);
        header.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
        oversizedClient.write(header);
      });
      oversizedClient.once('close', () => resolve());
      oversizedClient.on('error', () => undefined);
    });

    const valid = makeEnvelope(1, 77, { type: 'RequestVote' });
    a.send(2, valid);

    await waitUntil(() => listener1.length === 1 && listener2.length === 1);
    expect(listener1).toEqual([{ from: 1, env: valid }]);
    expect(listener2).toEqual([{ from: 1, env: valid }]);
  });

  it('UT-M1-04 a throwing onMessage handler neither skips later handlers nor escapes the socket callback', async () => {
    const handlerErrors: unknown[] = [];
    const b = track(
      new TcpTransport({
        selfId: 2,
        rpcPort: 0,
        peers: [],
        faultInjector: new FaultInjector({ selfId: 2 }),
        onHandlerError: (err) => handlerErrors.push(err),
      }),
    );
    await b.start();
    const after: Envelope[] = [];
    b.onMessage(() => {
      throw new Error('bad handler');
    });
    b.onMessage((_from, env) => after.push(env));

    const a = track(
      new TcpTransport({
        selfId: 1,
        rpcPort: 0,
        peers: [{ id: 2, host: '127.0.0.1', rpcPort: b.boundPort() }],
        faultInjector: new FaultInjector({ selfId: 1 }),
      }),
    );
    await a.start();
    a.send(2, makeEnvelope(1, 1));
    a.send(2, makeEnvelope(1, 2));

    await waitUntil(() => after.length === 2);
    expect(after.map((e) => e.lamport)).toEqual([1, 2]);
    expect(handlerErrors).toEqual([new Error('bad handler'), new Error('bad handler')]);
  });

  it('UT-M1-04 reconnect backoff doubles up to maxBackoffMs and resets after a successful connect', async () => {
    await withProbedPort(async (portB) => {
      const delays: number[] = [];
      const a = track(
        new TcpTransport({
          selfId: 1,
          rpcPort: 0,
          peers: [{ id: 2, host: '127.0.0.1', rpcPort: portB }],
          faultInjector: new FaultInjector({ selfId: 1 }),
          initialBackoffMs: 5,
          maxBackoffMs: 40,
          onReconnectScheduled: (peer, delayMs) => {
            if (peer === 2) delays.push(delayMs);
          },
        }),
      );
      await a.start();
      await waitUntil(() => delays.length >= 6);
      expect(delays.slice(0, 6)).toEqual([5, 10, 20, 40, 40, 40]);

      const b = track(new TcpTransport({ selfId: 2, rpcPort: portB, peers: [], faultInjector: new FaultInjector({ selfId: 2 }) }));
      await b.start();
      await waitUntil(() => a.isConnected(2));

      const before = delays.length;
      await b.stop();
      await waitUntil(() => delays.length > before);
      expect(delays[before]).toBe(5);
    });
  });

  it('UT-M1-04 keeps only the newest maxQueuedFrames frames for an offline peer', async () => {
    await withProbedPort(async (portB) => {
      const a = track(
        new TcpTransport({
          selfId: 1,
          rpcPort: 0,
          peers: [{ id: 2, host: '127.0.0.1', rpcPort: portB }],
          faultInjector: new FaultInjector({ selfId: 1 }),
          initialBackoffMs: 5,
          maxBackoffMs: 20,
          maxQueuedFrames: 3,
        }),
      );
      await a.start();
      for (let i = 1; i <= 10; i++) a.send(2, makeEnvelope(1, i));

      const received: Envelope[] = [];
      const b = track(new TcpTransport({ selfId: 2, rpcPort: portB, peers: [], faultInjector: new FaultInjector({ selfId: 2 }) }));
      b.onMessage((_from, env) => received.push(env));
      await b.start();

      await waitUntil(() => received.length >= 3);
      a.send(2, makeEnvelope(1, 11));
      await waitUntil(() => received.length >= 4);
      expect(received.map((e) => e.lamport)).toEqual([8, 9, 10, 11]);
    });
  });

  it('UT-M1-04 handles lifecycle edge cases cleanly without leaking handles', async () => {
    const fi = new FaultInjector({ selfId: 1 });
    const codec = new LengthPrefixCodec();
    const transport = track(
      new TcpTransport({
        selfId: 1,
        rpcPort: 0,
        peers: [],
        faultInjector: fi,
        codec,
      }),
    );

    expect(() => transport.boundPort()).toThrow('TcpTransport is not listening');

    await transport.start();
    const port = transport.boundPort();
    expect(port).toBeGreaterThan(0);

    // Idempotent start()
    await transport.start();
    expect(transport.boundPort()).toBe(port);

    // Unknown peer is ignored safely
    transport.send(999, makeEnvelope(1, 1));

    await transport.stop();
    // Sending after stop drops cleanly and stop() is idempotent
    transport.send(999, makeEnvelope(1, 2));
    await transport.stop();
    expect(() => transport.boundPort()).toThrow('TcpTransport is not listening');
  });
});
