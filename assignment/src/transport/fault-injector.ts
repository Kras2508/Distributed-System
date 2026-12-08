import type { FaultInjectorPort, FaultRules } from '../shared/ports/fault-injector.port';
import type { NodeId } from '../shared/types/envelope';

/** Default deterministic PRNG seed used when neither `seed` nor `rng` is provided. */
export const DEFAULT_FAULT_SEED = 1;

/** Options for constructing a FaultInjector instance. */
export interface FaultInjectorOptions {
  /** Local node ID when this injector guards a single node's transport. */
  selfId?: NodeId;
  /** Seed for the deterministic Mulberry32 PRNG. Defaults to DEFAULT_FAULT_SEED (ignored if `rng` is provided). */
  seed?: number;
  /** Custom PRNG returning values in [0, 1). Defaults to seeded Mulberry32 using `seed` or DEFAULT_FAULT_SEED. */
  rng?: () => number;
  /** Clock returning current time in milliseconds. Defaults to Date.now. */
  now?: () => number;
}

/**
 * Creates a deterministic pseudo-random number generator (Mulberry32)
 * yielding numbers in [0, 1).
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Throws RangeError unless `value` is finite and within `[min, max]` (or `>= min`). Shared with InMemoryNetwork. */
export function assertFiniteInRange(value: number, name: string, min: number, max?: number): void {
  if (!Number.isFinite(value) || value < min || (max !== undefined && value > max)) {
    const bound = max !== undefined ? `[${min}, ${max}]` : `>= ${min}`;
    throw new RangeError(`${name} must be a finite number in ${bound}, got ${value}`);
  }
}

/** One seeded drop decision: true drops the message (`pct` in [0, 100]). Shared with InMemoryNetwork. */
export function rollDrop(rng: () => number, pct: number): boolean {
  return pct > 0 && (pct >= 100 || rng() * 100 < pct);
}

/**
 * Transport-layer fault injector implementing FaultInjectorPort (FR-M9-02).
 * Supports deterministic message drops, fixed delivery delays, network partitions,
 * and temporary total pauses (simulating GC/process freezes).
 */
export class FaultInjector implements FaultInjectorPort {
  readonly selfId?: NodeId;
  readonly seed: number;
  private readonly rng: () => number;
  private readonly now: () => number;
  private state: FaultRules = {
    dropPct: 0,
    delayMs: 0,
    reachable: null,
    pausedUntil: 0,
  };

  constructor(options: FaultInjectorOptions = {}) {
    this.selfId = options.selfId;
    this.seed = options.seed ?? DEFAULT_FAULT_SEED;
    this.rng = options.rng ?? createSeededRng(this.seed);
    this.now = options.now ?? (() => Date.now());
  }

  /** Returns a defensive snapshot of the active fault rules. */
  rules(): Readonly<FaultRules> {
    return {
      dropPct: this.state.dropPct,
      delayMs: this.state.delayMs,
      reachable: this.state.reachable ? new Set(this.state.reachable) : null,
      pausedUntil: this.state.pausedUntil,
    };
  }

  /** Sets the random drop percentage in [0, 100]. */
  setDrop(pct: number): void {
    assertFiniteInRange(pct, 'dropPct', 0, 100);
    this.state.dropPct = pct;
  }

  /** Sets the fixed delivery delay in milliseconds (>= 0). */
  setDelay(ms: number): void {
    assertFiniteInRange(ms, 'delayMs', 0);
    this.state.delayMs = ms;
  }

  /**
   * Restricts communication to nodes in `reachable`.
   * When `selfId` is configured, traffic to or from `selfId` is allowed iff the
   * remote peer is in `reachable` (even if `selfId` itself is omitted from `reachable`);
   * loopback (`from === to`) remains allowed.
   * When `selfId` is omitted, any non-loopback message requires both endpoints in `reachable`.
   */
  partition(reachable: NodeId[]): void {
    this.state.reachable = new Set(reachable);
  }

  /** Pauses all send/receive traffic for `seconds` (>= 0) starting from `now()`. */
  pause(seconds: number): void {
    assertFiniteInRange(seconds, 'pause seconds', 0);
    this.state.pausedUntil = this.now() + seconds * 1000;
  }

  /** Clears all active drop, delay, partition, and pause rules. */
  heal(): void {
    this.state = {
      dropPct: 0,
      delayMs: 0,
      reachable: null,
      pausedUntil: 0,
    };
  }

  /**
   * Decides whether a message from `from` to `to` should be delivered.
   * Returns the delay in milliseconds, or `null` if the message is dropped.
   */
  decide(from: NodeId, to: NodeId): number | null {
    if (this.now() < this.state.pausedUntil) {
      return null;
    }
    if (this.isBlockedByPartition(from, to)) {
      return null;
    }
    if (rollDrop(this.rng, this.state.dropPct)) {
      return null;
    }
    return this.state.delayMs;
  }

  private isBlockedByPartition(from: NodeId, to: NodeId): boolean {
    const { reachable } = this.state;
    if (reachable === null || from === to) {
      return false;
    }
    if (this.selfId !== undefined) {
      if (from === this.selfId) {
        return !reachable.has(to);
      }
      if (to === this.selfId) {
        return !reachable.has(from);
      }
    }
    return !reachable.has(from) || !reachable.has(to);
  }
}
