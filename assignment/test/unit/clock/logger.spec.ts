import type { DestinationStream } from 'pino';
import { LamportClock } from '../../../src/clock/lamport';
import { createNodeLogger } from '../../../src/clock/logger';

interface LogRecord {
  nodeId: number;
  term: number;
  lamport: number;
  msg: string;
  [key: string]: unknown;
}

function createMemoryStream(): { stream: DestinationStream; entries: () => LogRecord[] } {
  const lines: string[] = [];
  const stream: DestinationStream = {
    write(chunk: string): void {
      lines.push(chunk);
    },
  };
  return {
    stream,
    entries: () => lines.map((line) => JSON.parse(line) as LogRecord),
  };
}

describe('UT-M5-01 NodeLogger (pino with nodeId, term, lamport)', () => {
  it('UT-M5-01 attaches nodeId, term, and lamport to every log line without mutating clock', () => {
    const clock = new LamportClock(5);
    const term = 2;
    const { stream, entries } = createMemoryStream();
    const logger = createNodeLogger({ nodeId: 3, clock, getTerm: () => term, destination: stream });

    logger.info({ action: 'vote' }, 'vote committed');

    const logs = entries();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      nodeId: 3,
      term: 2,
      lamport: 5,
      action: 'vote',
      msg: 'vote committed',
    });
    // Logging must observe clock.now(), never advance the Lamport clock
    expect(clock.now()).toBe(5);
  });

  it('UT-M5-01 reflects dynamic term and lamport updates on subsequent log lines and child loggers', () => {
    const clock = new LamportClock();
    let currentTerm = 1;
    const { stream, entries } = createMemoryStream();
    const logger = createNodeLogger({ nodeId: 4, clock, getTerm: () => currentTerm, destination: stream });
    const child = logger.child({ component: 'phase-controller' });

    logger.info('boot');

    clock.tick();
    clock.onReceive(9); // max(1, 9) + 1 = 10
    currentTerm = 3;
    child.warn({ phase: 'NIGHT' }, 'phase closing');

    const logs = entries();
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ nodeId: 4, term: 1, lamport: 0, msg: 'boot' });
    expect(logs[1]).toMatchObject({
      nodeId: 4,
      term: 3,
      lamport: 10,
      component: 'phase-controller',
      phase: 'NIGHT',
      msg: 'phase closing',
    });
  });

  it('UT-M5-01 supports default destination with silent level and rejects non-integer nodeId', () => {
    const clock = new LamportClock();
    const silentLogger = createNodeLogger({ nodeId: 1, clock, getTerm: () => 0, level: 'silent' });

    expect(silentLogger.level).toBe('silent');
    expect(() => createNodeLogger({ nodeId: 1.5, clock, getTerm: () => 0 })).toThrow(RangeError);
    expect(() => createNodeLogger({ nodeId: Number.NaN, clock, getTerm: () => 0 })).toThrow(RangeError);
  });
});
