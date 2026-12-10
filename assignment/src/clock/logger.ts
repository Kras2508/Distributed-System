import pino, { type DestinationStream, type LevelWithSilent, type Logger, type LoggerOptions } from 'pino';
import type { LogicalClock } from '../shared/ports/clock.port';
import type { NodeId } from '../shared/types/envelope';

export interface NodeLoggerOptions {
  nodeId: NodeId;
  clock: LogicalClock;
  /** Returns the node's current term dynamically for every log line. */
  getTerm: () => number;
  level?: LevelWithSilent;
  destination?: DestinationStream;
}

/**
 * Creates a pino logger that automatically attaches `{ nodeId, term, lamport }`
 * to every emitted log entry, including child loggers (FR-M5-03, NFR-OBS-01).
 */
export function createNodeLogger(options: NodeLoggerOptions): Logger {
  const { nodeId, clock, getTerm, level = 'info', destination } = options;
  if (!Number.isInteger(nodeId)) {
    throw new RangeError(`nodeId must be an integer, got ${nodeId}`);
  }

  const pinoOptions: LoggerOptions = {
    level,
    base: { nodeId },
    mixin() {
      return {
        term: getTerm(),
        lamport: clock.now(),
      };
    },
  };

  return destination ? pino(pinoOptions, destination) : pino(pinoOptions);
}
