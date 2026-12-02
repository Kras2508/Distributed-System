/** Lamport clock (FR-M5-03). Owner: Kras (KR-01). */
import type { LogicalClock } from '../shared/clock.port';

export class LamportClock implements LogicalClock {
  private value = 0;
  tick(): number {
    throw new Error('TODO KR-01');
  }
  onReceive(_remote: number): number {
    throw new Error('TODO KR-01');
  }
  now(): number {
    return this.value;
  }
}
