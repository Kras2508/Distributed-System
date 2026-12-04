const DEFAULT_MIN_MS = 1500;
const DEFAULT_MAX_MS = 3000;

/** Opaque handle returned by a `TimerScheduler` implementation. */
export type TimerHandle = ReturnType<typeof setTimeout> | number | string;

/** Injectable timer backend (real `globalThis` timers, Jest fake timers, or deterministic test clock). */
export interface TimerScheduler {
  setTimeout(callback: () => void, delayMs: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/** Configuration options for `ElectionTimer`. */
export interface ElectionTimerOptions {
  minMs?: number;
  maxMs?: number;
  rng?: () => number;
  scheduler?: TimerScheduler;
  onTimeout?: () => void;
}

function createDefaultScheduler(): TimerScheduler {
  return {
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

/**
 * Randomized Raft election timer (FR-M3-01) supporting injectable RNG and scheduler.
 * Picks a uniform integer timeout in `[minMs, maxMs]` (default `[1500, 3000]` ms) on each `reset()`.
 */
export class ElectionTimer {
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly rng: () => number;
  private readonly scheduler: TimerScheduler;

  private onTimeout: (() => void) | null;
  private handle: TimerHandle | null = null;
  private running = false;
  private timeoutMs: number | null = null;
  private generation = 0;

  constructor(options: ElectionTimerOptions = {}, onTimeout?: () => void) {
    const minMs = options.minMs ?? DEFAULT_MIN_MS;
    const maxMs = options.maxMs ?? DEFAULT_MAX_MS;
    if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || minMs <= 0 || minMs > maxMs) {
      throw new Error(`Invalid ElectionTimer bounds: minMs=${minMs}, maxMs=${maxMs}`);
    }

    const rng = options.rng ?? Math.random;
    if (typeof rng !== 'function') {
      throw new Error('ElectionTimer rng must be a function');
    }

    const scheduler = options.scheduler ?? createDefaultScheduler();
    if (typeof scheduler.setTimeout !== 'function' || typeof scheduler.clearTimeout !== 'function') {
      throw new Error('ElectionTimer scheduler must provide setTimeout and clearTimeout');
    }

    const callback = onTimeout ?? options.onTimeout ?? null;
    if (callback !== null && typeof callback !== 'function') {
      throw new Error('ElectionTimer onTimeout callback must be a function');
    }

    this.minMs = minMs;
    this.maxMs = maxMs;
    this.rng = rng;
    this.scheduler = scheduler;
    this.onTimeout = callback;
  }

  /** Registers the timeout callback and schedules a fresh election timeout. */
  start(onTimeout: () => void): void {
    if (typeof onTimeout !== 'function') {
      throw new Error('ElectionTimer start() requires a callback function');
    }
    this.onTimeout = onTimeout;
    this.reset();
  }

  /** Cancels any pending timeout and schedules a new randomized timeout using the registered callback. */
  reset(): void {
    if (!this.onTimeout) {
      throw new Error('ElectionTimer reset() called without a registered callback');
    }
    this.stop();

    const delayMs = this.randomTimeout();
    const callback = this.onTimeout;
    const gen = this.generation;

    this.running = true;
    this.timeoutMs = delayMs;
    this.handle = this.scheduler.setTimeout(() => {
      // Clear running state before invoking callback so onTimeout() can safely inspect or reset().
      if (gen !== this.generation || !this.running) return;
      this.handle = null;
      this.running = false;
      this.timeoutMs = null;
      callback();
    }, delayMs);
  }

  /** Cancels any pending timeout and marks the timer as stopped. */
  stop(): void {
    this.generation += 1;
    if (this.handle !== null) {
      this.scheduler.clearTimeout(this.handle);
      this.handle = null;
    }
    this.running = false;
    this.timeoutMs = null;
  }

  /** Returns true while a scheduled timeout is pending. */
  isRunning(): boolean {
    return this.running;
  }

  /** Returns the currently scheduled delay in milliseconds, or null when stopped. */
  currentTimeoutMs(): number | null {
    return this.timeoutMs;
  }

  private randomTimeout(): number {
    const sample = this.rng();
    if (!Number.isFinite(sample)) {
      throw new Error(`ElectionTimer rng() must return a finite number, got ${sample}`);
    }
    const span = this.maxMs - this.minMs + 1;
    const raw = Math.floor(sample * span) + this.minMs;
    return Math.min(this.maxMs, Math.max(this.minMs, raw));
  }
}
