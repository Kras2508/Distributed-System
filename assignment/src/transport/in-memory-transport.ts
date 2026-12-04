import { createSeededRng } from './fault-injector';
import type { FaultInjectorPort } from '../shared/ports/fault-injector.port';
import type { TransportPort } from '../shared/ports/transport.port';
import type { Envelope, NodeId } from '../shared/types/envelope';

/** Timer scheduler abstraction so tests can inject custom timers or use Jest fake timers. */
export interface NetworkScheduler {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

/** Options for constructing an InMemoryNetwork instance. */
export interface InMemoryNetworkOptions {
  scheduler?: NetworkScheduler;
}

interface RegisteredNode {
  transport: InMemoryTransport;
  faultInjector?: FaultInjectorPort;
}

/**
 * Simulated in-memory network routing envelopes between registered InMemoryTransport nodes.
 * Supports deterministic seeded drops, fixed delays, network partitions, and per-node fault injectors.
 */
export class InMemoryNetwork {
  private readonly rng: () => number;
  private readonly scheduler: NetworkScheduler;
  private readonly nodes = new Map<NodeId, RegisteredNode>();
  private readonly pendingTimers = new Set<unknown>();
  private groups: Array<Set<NodeId>> | null = null;
  private dropPct = 0;
  private delayMs = 0;

  constructor(seed = 1, options?: InMemoryNetworkOptions) {
    this.rng = createSeededRng(seed);
    this.scheduler = options?.scheduler ?? {
      setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    };
  }

  /** Registers a node's transport and optional per-node fault injector with this network. */
  register(id: NodeId, transport: InMemoryTransport, faultInjector?: FaultInjectorPort): void {
    this.nodes.set(id, { transport, faultInjector });
  }

  /** Unregisters a node from this network. */
  unregister(id: NodeId): void {
    this.nodes.delete(id);
  }

  /**
   * Routes an envelope from `from` to `to`, applying partition rules, network/node fault
   * injectors, wire-isolation cloning, and scheduled delivery delay.
   */
  deliver(from: NodeId, to: NodeId, env: Envelope): void {
    const sender = this.nodes.get(from);
    const target = this.nodes.get(to);
    if (!sender || !target || !sender.transport.isStarted() || !target.transport.isStarted()) {
      return;
    }

    if (this.groups !== null && from !== to && !this.groups.some((g) => g.has(from) && g.has(to))) {
      return;
    }

    if (this.dropPct > 0) {
      if (this.dropPct >= 100 || this.rng() * 100 < this.dropPct) {
        return;
      }
    }

    const senderDelay = sender.faultInjector ? sender.faultInjector.decide(from, to) : 0;
    if (senderDelay === null) {
      return;
    }

    const receiverDelay = target.faultInjector ? target.faultInjector.decide(from, to) : 0;
    if (receiverDelay === null) {
      return;
    }

    const totalDelay = this.delayMs + senderDelay + receiverDelay;
    const cloned = JSON.parse(JSON.stringify(env)) as Envelope;

    let completed = false;
    let handle: unknown;
    handle = this.scheduler.setTimeout(() => {
      completed = true;
      this.pendingTimers.delete(handle);
      const currentTarget = this.nodes.get(to);
      if (!currentTarget || !currentTarget.transport.isStarted()) {
        return;
      }
      currentTarget.transport.receive(from, cloned);
    }, totalDelay);

    if (!completed) {
      this.pendingTimers.add(handle);
    }
  }

  /** Partitions the network so cross-group traffic is dropped in both directions. */
  partition(groups: NodeId[][]): void {
    this.groups = groups.map((group) => new Set(group));
  }

  /** Clears network partitions, drops, delays, and heals all registered per-node fault injectors. */
  heal(): void {
    this.groups = null;
    this.dropPct = 0;
    this.delayMs = 0;
    for (const entry of this.nodes.values()) {
      entry.faultInjector?.heal();
    }
  }

  /** Sets the network-wide random drop percentage in [0, 100]. */
  setDrop(pct: number): void {
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      throw new RangeError(`dropPct must be a finite number in [0, 100], got ${pct}`);
    }
    this.dropPct = pct;
  }

  /** Sets the network-wide base delivery delay in milliseconds (>= 0). */
  setDelay(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`delayMs must be a finite number >= 0, got ${ms}`);
    }
    this.delayMs = ms;
  }

  /** Cancels all pending scheduled deliveries. */
  stopAll(): void {
    for (const handle of this.pendingTimers) {
      this.scheduler.clearTimeout(handle);
    }
    this.pendingTimers.clear();
  }
}

/**
 * In-memory implementation of TransportPort backed by a shared InMemoryNetwork.
 */
export class InMemoryTransport implements TransportPort {
  private readonly handlers: Array<(from: NodeId, env: Envelope) => void> = [];
  private started = false;

  constructor(
    private readonly selfId: NodeId,
    private readonly network: InMemoryNetwork,
    faultInjector?: FaultInjectorPort,
  ) {
    this.network.register(selfId, this, faultInjector);
  }

  /** Marks this transport as started so it can send and receive messages. */
  async start(): Promise<void> {
    this.started = true;
  }

  /** Marks this transport as stopped, dropping outgoing and in-flight deliveries. */
  async stop(): Promise<void> {
    this.started = false;
  }

  /** Sends an envelope to `to` via the backing network if this transport is started. */
  send(to: NodeId, env: Envelope): void {
    if (!this.started) {
      return;
    }
    this.network.deliver(this.selfId, to, env);
  }

  /** Appends a message listener invoked when envelopes arrive at this transport. */
  onMessage(handler: (from: NodeId, env: Envelope) => void): void {
    this.handlers.push(handler);
  }

  /** Delivers an envelope from `from` to all registered listeners if this transport is started. */
  receive(from: NodeId, env: Envelope): void {
    if (!this.started) {
      return;
    }
    for (const handler of [...this.handlers]) {
      handler(from, env);
    }
  }

  /** Returns whether this transport is currently started. */
  isStarted(): boolean {
    return this.started;
  }
}
