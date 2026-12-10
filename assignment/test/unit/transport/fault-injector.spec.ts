import { DEFAULT_FAULT_SEED, FaultInjector, createSeededRng } from '../../../src/transport/fault-injector';

describe('UT-M1-05 FaultInjector', () => {
  it('UT-M1-05 setDrop(100) drops all messages and setDrop(0) delivers all', () => {
    const fi = new FaultInjector({ seed: 42 });

    fi.setDrop(100);
    for (let i = 0; i < 50; i++) {
      expect(fi.decide(1, 2)).toBeNull();
    }

    fi.setDrop(0);
    for (let i = 0; i < 50; i++) {
      expect(fi.decide(1, 2)).toBe(0);
    }
  });

  it('UT-M1-05 seeded partial drop is deterministic and reproducible', () => {
    const fiA = new FaultInjector({ seed: 1337 });
    const fiB = new FaultInjector({ seed: 1337 });
    fiA.setDrop(50);
    fiB.setDrop(50);

    const resultsA: Array<number | null> = [];
    const resultsB: Array<number | null> = [];
    for (let i = 0; i < 100; i++) {
      resultsA.push(fiA.decide(1, 2));
      resultsB.push(fiB.decide(1, 2));
    }

    expect(resultsA).toEqual(resultsB);
    const drops = resultsA.filter((r) => r === null).length;
    expect(drops).toBeGreaterThan(20);
    expect(drops).toBeLessThan(80);
  });

  it('UT-M1-05 default FaultInjector instances without seed or rng share deterministic seeded RNG', () => {
    const fiA = new FaultInjector();
    const fiB = new FaultInjector();
    expect(fiA.seed).toBe(DEFAULT_FAULT_SEED);
    expect(fiB.seed).toBe(DEFAULT_FAULT_SEED);

    fiA.setDrop(50);
    fiB.setDrop(50);

    const resultsA: Array<number | null> = [];
    const resultsB: Array<number | null> = [];
    for (let i = 0; i < 100; i++) {
      resultsA.push(fiA.decide(1, 2));
      resultsB.push(fiB.decide(1, 2));
    }

    expect(resultsA).toEqual(resultsB);
    const drops = resultsA.filter((r) => r === null).length;
    expect(drops).toBeGreaterThan(20);
    expect(drops).toBeLessThan(80);
  });

  it('UT-M1-05 createSeededRng produces reproducible values in [0, 1) and supports custom rng', () => {
    const rng1 = createSeededRng(99);
    const rng2 = createSeededRng(99);
    const seq1 = Array.from({ length: 10 }, () => rng1());
    const seq2 = Array.from({ length: 10 }, () => rng2());

    expect(seq1).toEqual(seq2);
    for (const v of seq1) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }

    const customFi = new FaultInjector({ rng: () => 0.49 });
    customFi.setDrop(50);
    expect(customFi.decide(1, 2)).toBeNull();
    customFi.setDrop(49);
    expect(customFi.decide(1, 2)).toBe(0);
  });

  it('UT-M1-05 partition with selfId allows listed peers even when selfId is omitted from reachable', () => {
    const fi = new FaultInjector({ selfId: 1 });

    // Reachable contains peer IDs [2, 3] without selfId (1): node 1 can communicate with 2 and 3
    fi.partition([2, 3]);
    expect(fi.decide(1, 2)).toBe(0);
    expect(fi.decide(2, 1)).toBe(0);
    expect(fi.decide(1, 3)).toBe(0);
    expect(fi.decide(1, 4)).toBeNull();
    expect(fi.decide(4, 1)).toBeNull();
    expect(fi.decide(1, 1)).toBe(0);

    // Reachable includes selfId [1, 2]: peers in reachable allowed, others blocked
    fi.partition([1, 2]);
    expect(fi.decide(1, 2)).toBe(0);
    expect(fi.decide(2, 1)).toBe(0);
    expect(fi.decide(1, 3)).toBeNull();
    expect(fi.decide(3, 1)).toBeNull();
  });

  it('UT-M1-05 partition without selfId acts as network-level filter requiring both endpoints reachable', () => {
    const netFi = new FaultInjector();
    netFi.partition([1, 2]);

    expect(netFi.decide(1, 2)).toBe(0);
    expect(netFi.decide(2, 1)).toBe(0);
    expect(netFi.decide(1, 3)).toBeNull();
    expect(netFi.decide(3, 1)).toBeNull();
    expect(netFi.decide(3, 4)).toBeNull();
    expect(netFi.decide(3, 3)).toBe(0);
  });

  it('UT-M1-05 pause drops all traffic until fake clock reaches pausedUntil', () => {
    let clock = 10_000;
    const fi = new FaultInjector({ selfId: 1, now: () => clock });
    fi.setDelay(25);
    fi.pause(3);

    expect(fi.rules().pausedUntil).toBe(13_000);
    expect(fi.decide(1, 2)).toBeNull();
    expect(fi.decide(2, 1)).toBeNull();
    expect(fi.decide(1, 1)).toBeNull();

    clock = 12_999;
    expect(fi.decide(1, 2)).toBeNull();

    clock = 13_000;
    expect(fi.decide(1, 2)).toBe(25);

    clock = 15_000;
    expect(fi.decide(2, 1)).toBe(25);
  });

  it('UT-M1-05 setDelay configures delivery latency returned by decide', () => {
    const fi = new FaultInjector({ selfId: 1, seed: 7 });
    fi.setDelay(120);
    expect(fi.decide(1, 2)).toBe(120);

    fi.setDelay(0);
    expect(fi.decide(1, 2)).toBe(0);
  });

  it('UT-M1-05 heal clears all rules and rules() returns a defensive copy', () => {
    let clock = 5_000;
    const fi = new FaultInjector({ selfId: 1, now: () => clock });
    const group = [1, 2];

    fi.setDrop(100);
    fi.setDelay(75);
    fi.partition(group);
    fi.pause(10);

    // Mutating caller's array after partition() must not alter injector state
    group.push(3);
    const snapshot = fi.rules();
    expect(snapshot.dropPct).toBe(100);
    expect(snapshot.delayMs).toBe(75);
    expect(snapshot.pausedUntil).toBe(15_000);
    expect(snapshot.reachable).toEqual(new Set([1, 2]));

    // Mutating returned Set must not alter injector state
    snapshot.reachable?.add(4);
    expect(fi.rules().reachable).toEqual(new Set([1, 2]));

    fi.heal();
    expect(fi.rules()).toEqual({
      dropPct: 0,
      delayMs: 0,
      reachable: null,
      pausedUntil: 0,
    });
    expect(fi.decide(1, 3)).toBe(0);
    expect(fi.decide(3, 1)).toBe(0);
  });

  it('UT-M1-05 invalid inputs throw RangeError', () => {
    const fi = new FaultInjector();

    expect(() => fi.setDrop(-1)).toThrow(RangeError);
    expect(() => fi.setDrop(101)).toThrow(RangeError);
    expect(() => fi.setDrop(Number.NaN)).toThrow(RangeError);
    expect(() => fi.setDrop(Number.POSITIVE_INFINITY)).toThrow(RangeError);

    expect(() => fi.setDelay(-0.1)).toThrow(RangeError);
    expect(() => fi.setDelay(Number.NaN)).toThrow(RangeError);
    expect(() => fi.setDelay(Number.POSITIVE_INFINITY)).toThrow(RangeError);

    expect(() => fi.pause(-1)).toThrow(RangeError);
    expect(() => fi.pause(Number.NaN)).toThrow(RangeError);
    expect(() => fi.pause(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
