import type { LogEntry } from '../shared/ports/action-log.port';
import type { ProcessedResult } from '../shared/ports/hooks.port';
import type { ApplyResult } from '../shared/types/entries';
import { HANDLERS } from './entry-handlers';
import { cloneGameState, createInitialGameState, type DomainEvent, type GameState } from './game-state';
import { hashState } from './hash';

export interface ApplyOutcome {
  state: GameState;
  /** Result recorded for this offset; also stored in `processed` when the entry has a requestId. */
  result: ApplyResult;
  events: DomainEvent[];
}

/**
 * Pure, deterministic transition (KR-02d, FR-M7-03, ADR-02): the same (state, entry) gives the same outcome
 * on every node. Never mutates `state`; never reads clocks, randomness or the environment.
 *
 * Order of checks:
 *  1. requestId already processed → return the stored result, state unchanged (exactly-once, FR-M5-02);
 *  2. clientSeq ≤ highest committed seq of that client → Rejected(STALE), still recorded in processed;
 *  3. game rules for the entry type; a violation is Rejected(reason) and still recorded in processed.
 */
export function apply(state: GameState, entry: LogEntry): ApplyOutcome {
  const { requestId, clientId, clientSeq } = entry;
  if (requestId !== undefined) {
    const previous = state.processed.get(requestId);
    if (previous) return { state, result: { ...previous }, events: [] };
  }

  const next = cloneGameState(state);
  const seenSeq = clientId !== undefined ? next.clientSeq.get(clientId) : undefined;
  if (clientSeq !== undefined && seenSeq !== undefined && clientSeq <= seenSeq) {
    return finish(next, entry, { ok: false, offset: entry.offset, reason: 'STALE' }, []);
  }
  if (clientId !== undefined && clientSeq !== undefined) next.clientSeq.set(clientId, clientSeq);

  const handler = HANDLERS[entry.type] as (s: GameState, e: LogEntry) => ReturnType<(typeof HANDLERS)['NoOp']>;
  const outcome = handler(next, entry);
  if ('reject' in outcome) return finish(next, entry, { ok: false, offset: entry.offset, reason: outcome.reject }, []);
  if ('ignored' in outcome) return finish(next, entry, { ok: false, offset: entry.offset }, []);
  return finish(next, entry, { ok: true, offset: entry.offset }, outcome.events);
}

function finish(next: GameState, entry: LogEntry, result: ApplyResult, events: DomainEvent[]): ApplyOutcome {
  if (entry.requestId !== undefined) next.processed.set(entry.requestId, { ...result });
  return { state: next, result, events };
}

/** Replays a whole committed log from the initial state (tests, snapshot checks). */
export function replay(entries: readonly LogEntry[], initial: GameState = createInitialGameState()): GameState {
  return entries.reduce((s, e) => apply(s, e).state, initial);
}

/** Lookup used by the cluster's ForwardHandler for duplicate Forwards (hooks.port ProcessedLookup, FR-M4-07). */
export function lookupProcessed(state: GameState, requestId: string): ProcessedResult | undefined {
  const r = state.processed.get(requestId);
  return r ? { offset: r.offset, ok: r.ok, ...(r.reason ? { reason: r.reason } : {}) } : undefined;
}

export { hashState };
