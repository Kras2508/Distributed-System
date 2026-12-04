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
    await b.start();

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

  it('UT-M1-04 reconnects with exponential backoff when peer disconnects or restarts on same port', async () => {
    const fiA = new FaultInjector({ selfId: 1 });
    const fiB = new FaultInjector({ selfId: 2 });
    const portB = await allocateEphemeralPort();

    // Start sender before peer is listening so initial connect hits ECONNREFUSED and enters backoff.
    const a = track(
      new TcpTransport({
        selfId: 1,
        rpcPort: 0,
        peers: [{ id: 2, host: '127.0.0.1', rpcPort: portB }],
        faultInjector: fiA,
        initialBackoffMs: 20,
        maxBackoffMs: 80,
      }),
    );
    await a.start();
    const portA = a.boundPort();

    // Queue a message while peer is offline.
    const queuedBeforeStart = makeEnvelope(1, 1);
    a.send(2, queuedBeforeStart);
    await sleep(45);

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

    // Stop peer B, send while B is down, then restart B on the exact same port.
    await b1.stop();
    await sleep(30);

    const sentDuringOutage = makeEnvelope(1, 2);
    a.send(2, sentDuringOutage);

    await sleep(50);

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

  it('UT-M1-04 FaultInjector blocks on send and receive and delays delivery with setDelay', async () => {
    const { a, b, fiA, fiB } = await createPair();
    const receivedByB: Envelope[] = [];
    b.onMessage((_from, env) => receivedByB.push(env));

    // Send-side drop
    fiA.setDrop(100);
    a.send(2, makeEnvelope(1, 1));
    await sleep(40);
    expect(receivedByB).toHaveLength(0);

    // Send-side partition
    fiA.heal();
    fiA.partition([1]);
    a.send(2, makeEnvelope(1, 2));
    await sleep(40);
    expect(receivedByB).toHaveLength(0);

    // Receive-side drop and partition
    fiA.heal();
    fiB.setDrop(100);
    a.send(2, makeEnvelope(1, 3));
    await sleep(40);
    expect(receivedByB).toHaveLength(0);

    fiB.heal();
    fiB.partition([2]);
    a.send(2, makeEnvelope(1, 4));
    await sleep(40);
    expect(receivedByB).toHaveLength(0);

    // Heal both and apply delay on both send and receive
    fiB.heal();
    fiA.setDelay(35);
    fiB.setDelay(35);
    const startMs = Date.now();
    const delayedEnv = makeEnvelope(1, 5);
    a.send(2, delayedEnv);

    await waitUntil(() => receivedByB.length === 1);
    const elapsedMs = Date.now() - startMs;
    expect(receivedByB).toEqual([delayedEnv]);
    expect(elapsedMs).toBeGreaterThanOrEqual(50);

    // Pending delay timers are cleared cleanly on stop()
    a.send(2, makeEnvelope(1, 6));
    await a.stop();
    await b.stop();
    await sleep(90);
    expect(receivedByB).toHaveLength(1);
  });

  it('UT-M1-04 delivers to multiple onMessage listeners and survives malformed or oversized raw frames', async () => {
    const { a, b, portB } = await createPair();
    const listener1: Array<{ from: NodeId; env: Envelope }> = [];
    const listener2: Array<{ from: NodeId; env: Envelope }> = [];

    b.onMessage((from, env) => listener1.push({ from, env }));
    b.onMessage((from, env) => listener2.push({ from, env }));

    // Raw TCP client sends malformed JSON frame
    const badJsonClient = net.createConnection({ host: '127.0.0.1', port: portB });
    rawSockets.push(badJsonClient);
    await new Promise<void>((resolve) => {
      badJsonClient.once('connect', () => {
        const body = Buffer.from('{not-valid-json', 'utf8');
        const frame = Buffer.allocUnsafe(4 + body.length);
        frame.writeUInt32BE(body.length, 0);
        body.copy(frame, 4);
        badJsonClient.write(frame);
      });
      badJsonClient.once('close', () => resolve());
      badJsonClient.on('error', () => undefined);
    });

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
