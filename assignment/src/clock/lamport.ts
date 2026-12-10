import type { LogicalClock } from '../shared/ports/clock.port';

/**
 * Lamport logical clock (FR-M5-03, Ch4).
 * Tracks causal ordering on inter-node messages and log lines for observability.
 */
export class LamportClock implements LogicalClock {
  private time: number;

  constructor(initial: number = 0) {
    assertNonNegativeInteger(initial, 'initial');
    this.time = initial;
  }

  /** Local event or message send: increments the clock by 1 and returns the new value. */
  tick(): number {
    this.time += 1;
    return this.time;
  }

  /** Message receive carrying `remote`: sets time = max(local, remote) + 1 and returns it. */
  onReceive(remote: number): number {
    assertNonNegativeInteger(remote, 'remote');
    this.time = Math.max(this.time, remote) + 1;
    return this.time;
  }

  /** Returns the current logical timestamp without modifying it. */
  now(): number {
    return this.time;
  }
}

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`LamportClock ${label} timestamp must be a non-negative safe integer, got ${value}`);
  }
}
