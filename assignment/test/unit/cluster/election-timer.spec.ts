import { ElectionTimer, TimerHandle, TimerScheduler } from '../../../src/cluster/election-timer';

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

interface ScheduledTask {
  id: number;
  delayMs: number;
  callback: () => void;
  cleared: boolean;
}

function createFakeScheduler(): {
  scheduler: TimerScheduler;
  tasks: ScheduledTask[];
  clearedHandles: TimerHandle[];
  advanceToNext: () => void;
} {
  let nextId = 1;
  const tasks: ScheduledTask[] = [];
  const clearedHandles: TimerHandle[] = [];

  const scheduler: TimerScheduler = {
    setTimeout(callback: () => void, delayMs: number): TimerHandle {
      const id = nextId++;
      tasks.push({ id, delayMs, callback, cleared: false });
      return id;
    },
    clearTimeout(handle: TimerHandle): void {
      clearedHandles.push(handle);
      const task = tasks.find((t) => t.id === handle);
      if (task) task.cleared = true;
    },
  };

  return {
    scheduler,
    tasks,
    clearedHandles,
    advanceToNext: () => {
      const active = tasks.find((t) => !t.cleared);
      if (active) {
        active.cleared = true;
        active.callback();
      }
    },
  };
}

describe('UT-M3-04 ElectionTimer', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('UT-M3-04-01 100 reset() calls with deterministic RNG produce timeouts in [1500, 3000] and are not constant', () => {
    const fake = createFakeScheduler();
    const timer = new ElectionTimer({
      rng: createSeededRng(42),
      scheduler: fake.scheduler,
      onTimeout: () => undefined,
    });

    const timeouts: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      timer.reset();
      const current = timer.currentTimeoutMs();
      expect(current).not.toBeNull();
      expect(current!).toBeGreaterThanOrEqual(1500);
      expect(current!).toBeLessThanOrEqual(3000);
      expect(Number.isInteger(current)).toBe(true);
      timeouts.push(current!);
    }

    timer.stop();
    expect(new Set(timeouts).size).toBeGreaterThan(1);
  });

  it('UT-M3-04-02 100 reset() calls with default Math.random and fake timers stay within [1500, 3000]', () => {
    const spy = jest.spyOn(Math, 'random').mockImplementation(createSeededRng(7));
    try {
      const timer = new ElectionTimer();
      timer.start(() => undefined);

      const timeouts: number[] = [];
      for (let i = 0; i < 100; i += 1) {
        timer.reset();
        const current = timer.currentTimeoutMs();
        expect(current).not.toBeNull();
        expect(current!).toBeGreaterThanOrEqual(1500);
        expect(current!).toBeLessThanOrEqual(3000);
        timeouts.push(current!);
      }

      timer.stop();
      expect(new Set(timeouts).size).toBeGreaterThan(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('UT-M3-04-03 rng extremes 0 and ~1 map inclusively to [minMs, maxMs]', () => {
    const fake = createFakeScheduler();
    const timerMin = new ElectionTimer({ minMs: 1500, maxMs: 3000, rng: () => 0, scheduler: fake.scheduler });
    const timerMax = new ElectionTimer({ minMs: 1500, maxMs: 3000, rng: () => 0.999999, scheduler: fake.scheduler });
    const timerEqual = new ElectionTimer({ minMs: 2000, maxMs: 2000, rng: () => 0.5, scheduler: fake.scheduler });

    timerMin.start(() => undefined);
    timerMax.start(() => undefined);
    timerEqual.start(() => undefined);

    expect(timerMin.currentTimeoutMs()).toBe(1500);
    expect(timerMax.currentTimeoutMs()).toBe(3000);
    expect(timerEqual.currentTimeoutMs()).toBe(2000);
  });

  it('UT-M3-04-04 fires callback once after chosen timeout using Jest fake timers', () => {
    const onTimeout = jest.fn();
    const timer = new ElectionTimer({ rng: () => 0.5 });

    expect(timer.isRunning()).toBe(false);
    expect(timer.currentTimeoutMs()).toBeNull();

    timer.start(onTimeout);
    const scheduled = timer.currentTimeoutMs();
    expect(scheduled).toBe(2250);
    expect(timer.isRunning()).toBe(true);

    jest.advanceTimersByTime(scheduled! - 1);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(timer.isRunning()).toBe(true);

    jest.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(timer.isRunning()).toBe(false);
    expect(timer.currentTimeoutMs()).toBeNull();

    jest.advanceTimersByTime(5000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('UT-M3-04-05 marks running=false before invoking callback so onTimeout can inspect or reset()', () => {
    const fake = createFakeScheduler();
    let seenRunningInsideCallback: boolean | null = null;
    let seenTimeoutInsideCallback: number | null = -1;

    const timer = new ElectionTimer({
      minMs: 1500,
      maxMs: 3000,
      rng: () => 0,
      scheduler: fake.scheduler,
    });

    let calls = 0;
    timer.start(() => {
      calls += 1;
      seenRunningInsideCallback = timer.isRunning();
      seenTimeoutInsideCallback = timer.currentTimeoutMs();
      if (calls === 1) {
        timer.reset();
      }
    });

    fake.advanceToNext();

    expect(calls).toBe(1);
    expect(seenRunningInsideCallback).toBe(false);
    expect(seenTimeoutInsideCallback).toBeNull();
    expect(timer.isRunning()).toBe(true);
    expect(timer.currentTimeoutMs()).toBe(1500);
  });

  it('UT-M3-04-06 calling reset() before expiry cancels previous timer and schedules a fresh timeout', () => {
    const values = [0.0, 0.9999];
    let idx = 0;
    const fake = createFakeScheduler();
    const onTimeout = jest.fn();

    const timer = new ElectionTimer({
      rng: () => values[idx++ % values.length],
      scheduler: fake.scheduler,
    });

    timer.start(onTimeout);
    expect(timer.currentTimeoutMs()).toBe(1500);
    expect(fake.tasks).toHaveLength(1);
    const firstHandle = fake.tasks[0].id;

    timer.reset();
    expect(fake.clearedHandles).toEqual([firstHandle]);
    expect(fake.tasks[0].cleared).toBe(true);
    expect(fake.tasks).toHaveLength(2);
    expect(timer.currentTimeoutMs()).toBe(3000);
    expect(timer.isRunning()).toBe(true);

    // Also verify with Jest fake timers that the cancelled earlier timeout does not fire
    const jestCallback = jest.fn();
    let jestIdx = 0;
    const jestTimer = new ElectionTimer({ rng: () => [0, 0.9999][jestIdx++] });
    jestTimer.start(jestCallback);
    jest.advanceTimersByTime(1400);
    jestTimer.reset();
    jest.advanceTimersByTime(200);
    expect(jestCallback).not.toHaveBeenCalled();

    jest.advanceTimersByTime(2800);
    expect(jestCallback).toHaveBeenCalledTimes(1);
  });

  it('UT-M3-04-07 calling stop() cancels pending timer and prevents callback from firing', () => {
    const onTimeout = jest.fn();
    const timer = new ElectionTimer({ rng: () => 0.25 });

    timer.start(onTimeout);
    expect(timer.isRunning()).toBe(true);
    expect(timer.currentTimeoutMs()).not.toBeNull();

    timer.stop();
    expect(timer.isRunning()).toBe(false);
    expect(timer.currentTimeoutMs()).toBeNull();

    jest.advanceTimersByTime(10000);
    expect(onTimeout).not.toHaveBeenCalled();

    // Idempotent second stop()
    timer.stop();
    expect(timer.isRunning()).toBe(false);
  });

  it('UT-M3-04-08 ignores stale callback invocation if scheduler fires a cleared handle', () => {
    let captured: (() => void) | null = null;
    const onTimeout = jest.fn();
    const timer = new ElectionTimer({
      scheduler: {
        setTimeout: (cb) => {
          captured = cb;
          return 1;
        },
        clearTimeout: () => undefined,
      },
    });

    timer.start(onTimeout);
    timer.stop();
    captured!();
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('UT-M3-04-09 options.onTimeout allows reset() without start()', () => {
    const onTimeout = jest.fn();
    const timer = new ElectionTimer({ minMs: 100, maxMs: 100, onTimeout });
    expect(timer.isRunning()).toBe(false);

    timer.reset();
    expect(timer.isRunning()).toBe(true);
    expect(timer.currentTimeoutMs()).toBe(100);

    jest.advanceTimersByTime(100);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('UT-M3-04-10 throws on invalid bounds, invalid options, non-finite rng, or reset() without callback', () => {
    expect(() => new ElectionTimer({ minMs: 0, maxMs: 100 })).toThrow();
    expect(() => new ElectionTimer({ minMs: -10, maxMs: 100 })).toThrow();
    expect(() => new ElectionTimer({ minMs: 3001, maxMs: 3000 })).toThrow();
    expect(() => new ElectionTimer({ minMs: Number.NaN, maxMs: 3000 })).toThrow();
    expect(() => new ElectionTimer({ minMs: 1500, maxMs: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => new ElectionTimer({ rng: 'bad' as unknown as () => number })).toThrow();
    expect(() => new ElectionTimer({ scheduler: {} as TimerScheduler })).toThrow();
    expect(() => new ElectionTimer({ onTimeout: 'bad' as unknown as () => void })).toThrow();

    const noCbTimer = new ElectionTimer();
    expect(() => noCbTimer.reset()).toThrow();
    expect(() => noCbTimer.start('bad' as unknown as () => void)).toThrow();

    const nanRngTimer = new ElectionTimer({ rng: () => Number.NaN });
    expect(() => nanRngTimer.start(() => undefined)).toThrow(RangeError);
  });

  it('UT-M3-04-11 throws RangeError when rng() returns out-of-range values outside [0, 1)', () => {
    for (const badSample of [-0.01, 1, 2, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const timer = new ElectionTimer({ rng: () => badSample });
      expect(() => timer.start(() => undefined)).toThrow(RangeError);
      expect(timer.isRunning()).toBe(false);
    }
  });
});
