import type { LogicalClock } from '../../../src/shared/ports/clock.port';
import { LamportClock } from '../../../src/clock/lamport';

describe('UT-M5-01 LamportClock', () => {
  it('UT-M5-01 starts at 0 by default and now() does not mutate time', () => {
    const clock: LogicalClock = new LamportClock();

    expect(clock.now()).toBe(0);
    expect(clock.now()).toBe(0);
  });

  it('UT-M5-01 supports custom non-negative initial timestamp', () => {
    const clock = new LamportClock(10);

    expect(clock.now()).toBe(10);
    expect(clock.tick()).toBe(11);
    expect(clock.now()).toBe(11);
  });

  it('UT-M5-01 tick() increments monotonically by 1 on each local/send event', () => {
    const clock = new LamportClock();

    expect(clock.tick()).toBe(1);
    expect(clock.tick()).toBe(2);
    expect(clock.tick()).toBe(3);
    expect(clock.now()).toBe(3);
  });

  it('UT-M5-01 onReceive() sets time to max(local, remote) + 1 for greater, equal, and smaller remote values', () => {
    const clock = new LamportClock();

    // remote > local (0): max(0, 7) + 1 = 8
    expect(clock.onReceive(7)).toBe(8);
    expect(clock.now()).toBe(8);

    // remote === local (8): max(8, 8) + 1 = 9
    expect(clock.onReceive(8)).toBe(9);
    expect(clock.now()).toBe(9);

    // remote < local (9): max(9, 2) + 1 = 10 (never moves backwards)
    expect(clock.onReceive(2)).toBe(10);
    expect(clock.now()).toBe(10);

    // remote === 0 while local === 10: max(10, 0) + 1 = 11
    expect(clock.onReceive(0)).toBe(11);
    expect(clock.now()).toBe(11);
  });

  it('UT-M5-01 preserves happens-before ordering (a -> b implies C(a) < C(b)) across nodes', () => {
    const nodeA = new LamportClock();
    const nodeB = new LamportClock();
    const nodeC = new LamportClock();

    // Node A does local work and sends m1 to B
    nodeA.tick();
    nodeA.tick();
    const sendM1 = nodeA.tick(); // 3

    // Node B receives m1, then sends m2 to C
    const recvM1 = nodeB.onReceive(sendM1); // max(0, 3) + 1 = 4
    const sendM2 = nodeB.tick(); // 5

    // Node C advances independently, then receives m2
    const cLocal = nodeC.tick(); // 1
    const recvM2 = nodeC.onReceive(sendM2); // max(1, 5) + 1 = 6

    expect(sendM1).toBe(3);
    expect(recvM1).toBe(4);
    expect(sendM2).toBe(5);
    expect(cLocal).toBe(1);
    expect(recvM2).toBe(6);
    expect(sendM1).toBeLessThan(recvM1);
    expect(recvM1).toBeLessThan(sendM2);
    expect(sendM2).toBeLessThan(recvM2);
  });

  it('UT-M5-01 rejects invalid initial and remote timestamps without corrupting state', () => {
    const invalidValues = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1];

    for (const bad of invalidValues) {
      expect(() => new LamportClock(bad)).toThrow(RangeError);
    }

    const clock = new LamportClock(5);
    for (const bad of invalidValues) {
      expect(() => clock.onReceive(bad)).toThrow(RangeError);
    }
    expect(clock.now()).toBe(5);
  });
});
