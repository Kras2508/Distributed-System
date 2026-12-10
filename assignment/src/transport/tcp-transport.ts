import * as net from 'node:net';
import { CodecError, LengthPrefixCodec, LengthPrefixDecoder } from './codec';
import type { FaultInjectorPort } from '../shared/ports/fault-injector.port';
import type { TransportPort } from '../shared/ports/transport.port';
import type { Envelope, NodeId } from '../shared/types/envelope';

/** Idle time before keepalive probes START; when a socket to a killed peer errors then depends on the OS probe count.
 * Liveness does not wait for it: RPC timeouts cover a dead peer, and one that comes back RSTs our next write. */
const KEEPALIVE_DELAY_MS = 5_000;

/** Network endpoint configuration for a remote cluster peer. */
export type TcpPeerEndpoint = { id: NodeId; host: string; rpcPort: number };

/** Configuration options for constructing a TcpTransport instance. */
export type TcpTransportOptions = {
  selfId: NodeId;
  host?: string;
  rpcPort: number;
  peers: readonly TcpPeerEndpoint[];
  faultInjector: FaultInjectorPort;
  codec?: LengthPrefixCodec;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  /** Frames kept per offline peer; the oldest is dropped beyond this (send is lossy). Default 1024. */
  maxQueuedFrames?: number;
  /** Observability hook: called with the delay of every scheduled reconnect attempt. */
  onReconnectScheduled?: (peer: NodeId, delayMs: number) => void;
  /** Called when an onMessage handler throws; other handlers still run. Default: ignore. */
  onHandlerError?: (err: unknown) => void;
};

interface PeerConnection {
  endpoint: TcpPeerEndpoint;
  socket: net.Socket | null;
  connected: boolean;
  queue: Buffer[];
  backoffMs: number;
  reconnectTimer: NodeJS.Timeout | null;
}

/**
 * TCP implementation of TransportPort (docs/08-protocol.md §8.1).
 * Maintains one persistent outbound connection per peer with exponential backoff
 * reconnect, length-prefixed JSON framing, and symmetric FaultInjector hooks.
 */
export class TcpTransport implements TransportPort {
  private readonly selfId: NodeId;
  private readonly host: string;
  private readonly rpcPort: number;
  private readonly faultInjector: FaultInjectorPort;
  private readonly codec: LengthPrefixCodec;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxQueuedFrames: number;
  private readonly onReconnectScheduled: (peer: NodeId, delayMs: number) => void;
  private readonly onHandlerError: (err: unknown) => void;

  private readonly peers = new Map<NodeId, PeerConnection>();
  private readonly handlers: Array<(from: NodeId, env: Envelope) => void> = [];
  private readonly inboundSockets = new Set<net.Socket>();
  private readonly pendingTimers = new Set<NodeJS.Timeout>();

  private server: net.Server | null = null;
  private running = false;

  constructor(options: TcpTransportOptions) {
    this.selfId = options.selfId;
    this.host = options.host ?? '127.0.0.1';
    this.rpcPort = options.rpcPort;
    this.faultInjector = options.faultInjector;
    this.codec = options.codec ?? new LengthPrefixCodec();
    this.initialBackoffMs = options.initialBackoffMs ?? 100;
    this.maxBackoffMs = options.maxBackoffMs ?? 1000;
    this.maxQueuedFrames = options.maxQueuedFrames ?? 1024;
    this.onReconnectScheduled = options.onReconnectScheduled ?? (() => undefined);
    this.onHandlerError = options.onHandlerError ?? (() => undefined);

    for (const endpoint of options.peers) {
      if (endpoint.id === this.selfId) continue;
      this.peers.set(endpoint.id, {
        endpoint,
        socket: null,
        connected: false,
        queue: [],
        backoffMs: this.initialBackoffMs,
        reconnectTimer: null,
      });
    }
  }

  /** Starts the TCP server and initiates outbound connections to configured peers. */
  async start(): Promise<void> {
    if (this.running) return;

    await new Promise<void>((resolve, reject) => {
      const server = net.createServer((socket) => this.handleInboundSocket(socket));
      this.server = server;

      const onStartupError = (err: Error): void => {
        this.server = null;
        reject(err);
      };

      server.once('error', onStartupError);
      server.listen(this.rpcPort, this.host, () => {
        server.off('error', onStartupError);
        // Absorb post-listen server errors so unexpected socket issues do not crash the node.
        server.on('error', () => undefined);
        resolve();
      });
    });

    this.running = true;
    for (const peer of this.peers.values()) {
      this.ensureConnected(peer);
    }
  }

  /** Returns the actual bound TCP listening port (supports ephemeral port 0). */
  boundPort(): number {
    const address = this.server?.address();
    if (!address || typeof address === 'string') throw new Error('TcpTransport is not listening');
    return address.port;
  }

  /** Sends an envelope one-way to `to`, applying FaultInjector send-side rules. */
  send(to: NodeId, env: Envelope): void {
    if (!this.running) return;
    const peer = this.peers.get(to);
    if (!peer) return;

    const delay = this.faultInjector.decide(this.selfId, to);
    if (delay === null) return;

    const frame = this.codec.encode(env);
    this.runWithDelay(delay, () => this.writeOrQueue(peer, frame));
  }

  /** True while the outbound connection to `peer` is established. */
  isConnected(peer: NodeId): boolean {
    return this.peers.get(peer)?.connected ?? false;
  }

  /** Registers an inbound message listener; multiple listeners are all invoked. */
  onMessage(handler: (from: NodeId, env: Envelope) => void): void {
    this.handlers.push(handler);
  }

  /** Stops the server, clears all timers, and destroys all inbound and outbound sockets. */
  async stop(): Promise<void> {
    if (!this.running && !this.server) return;
    this.running = false;

    for (const timer of this.pendingTimers) clearTimeout(timer);
    this.pendingTimers.clear();

    for (const peer of this.peers.values()) {
      if (peer.reconnectTimer !== null) {
        clearTimeout(peer.reconnectTimer);
        peer.reconnectTimer = null;
      }
      peer.queue.length = 0;
      peer.connected = false;
      if (peer.socket !== null) {
        const sock = peer.socket;
        peer.socket = null;
        sock.destroy();
      }
    }

    for (const socket of this.inboundSockets) socket.destroy();
    this.inboundSockets.clear();

    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private handleInboundSocket(socket: net.Socket): void {
    if (!this.running) return void socket.destroy();

    this.inboundSockets.add(socket);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, KEEPALIVE_DELAY_MS);
    const decoder = new LengthPrefixDecoder();

    socket.on('data', (chunk: Buffer) => {
      if (!this.running) return;
      let envelopes: Envelope[];
      let desync = false;
      try {
        envelopes = decoder.push(chunk);
      } catch (err: unknown) {
        if (!(err instanceof CodecError)) return void socket.destroy();
        // Frames decoded around a bad one are still valid; only a broken length prefix ends the connection.
        envelopes = err.partialFrames;
        desync = err.desync;
      }

      for (const env of envelopes) {
        if (!this.running) break;
        const delay = this.faultInjector.decide(env.senderId, this.selfId);
        if (delay === null) continue;
        this.runWithDelay(delay, () => this.deliver(env));
      }
      if (desync) socket.destroy();
    });

    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.inboundSockets.delete(socket));
  }

  /** Invokes every handler; one throwing handler cannot skip the others or escape the socket callback. */
  private deliver(env: Envelope): void {
    for (const handler of this.handlers) {
      try {
        handler(env.senderId, env);
      } catch (err: unknown) {
        this.onHandlerError(err);
      }
    }
  }

  private runWithDelay(delay: number, action: () => void): void {
    if (delay > 0) {
      const timer = setTimeout(() => {
        this.pendingTimers.delete(timer);
        if (this.running) action();
      }, delay);
      this.pendingTimers.add(timer);
      return;
    }
    action();
  }

  private writeOrQueue(peer: PeerConnection, frame: Buffer): void {
    if (!this.running) return;
    if (peer.connected && peer.socket !== null && !peer.socket.destroyed && peer.socket.writable) {
      peer.socket.write(frame);
      return;
    }
    if (peer.queue.length >= this.maxQueuedFrames) peer.queue.shift();
    peer.queue.push(frame);
    this.ensureConnected(peer);
  }

  private ensureConnected(peer: PeerConnection): void {
    if (!this.running || peer.socket !== null || peer.reconnectTimer !== null) return;

    peer.connected = false;
    const socket = net.createConnection({ host: peer.endpoint.host, port: peer.endpoint.rpcPort });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, KEEPALIVE_DELAY_MS);
    peer.socket = socket;

    socket.on('connect', () => {
      if (!this.running || peer.socket !== socket) {
        socket.destroy();
        return;
      }
      peer.connected = true;
      peer.backoffMs = this.initialBackoffMs;

      const queued = peer.queue.splice(0, peer.queue.length);
      for (const frame of queued) {
        if (!this.running || peer.socket !== socket || socket.destroyed) break;
        socket.write(frame);
      }
    });

    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      if (peer.socket !== socket) return;
      peer.socket = null;
      peer.connected = false;
      if (this.running) {
        this.scheduleReconnect(peer);
      } else {
        peer.queue.length = 0;
      }
    });
  }

  private scheduleReconnect(peer: PeerConnection): void {
    if (!this.running || peer.reconnectTimer !== null) return;
    const delay = peer.backoffMs;
    peer.backoffMs = Math.min(this.maxBackoffMs, peer.backoffMs * 2);
    this.onReconnectScheduled(peer.endpoint.id, delay);
    peer.reconnectTimer = setTimeout(() => {
      peer.reconnectTimer = null;
      this.ensureConnected(peer);
    }, delay);
  }
}
