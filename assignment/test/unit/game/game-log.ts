/** Test helper: builds committed LogEntry values with consecutive offsets for apply/replay tests. */
import type { LogEntry } from '../../../src/shared/ports/action-log.port';
import type { EntryPayloads, EntryType } from '../../../src/shared/types/entries';

export class GameLog {
  readonly entries: LogEntry[] = [];
  private seq = new Map<string, number>();

  constructor(private term = 1) {}

  /** System entry proposed by the GM (no requestId). */
  sys<T extends EntryType>(type: T, payload: EntryPayloads[T]): LogEntry<T> {
    return this.push({ type, payload } as LogEntry<T>);
  }

  /** Client request from `clientId`, with an auto-incremented clientSeq and requestId `${clientId}-${seq}`. */
  cmd<T extends EntryType>(clientId: string, type: T, payload: EntryPayloads[T], seq?: number): LogEntry<T> {
    const s = seq ?? (this.seq.get(clientId) ?? 0) + 1;
    this.seq.set(clientId, Math.max(s, this.seq.get(clientId) ?? 0));
    return this.push({ type, payload, clientId, clientSeq: s, requestId: `${clientId}-${s}` } as LogEntry<T>);
  }

  /** Re-commits an identical request (client retry with the same requestId). */
  retry<T extends EntryType>(previous: LogEntry<T>): LogEntry<T> {
    const { term: _t, offset: _o, ...rest } = previous;
    return this.push(rest as LogEntry<T>);
  }

  join(id: string): LogEntry<'PlayerJoined'> {
    return this.cmd(id, 'PlayerJoined', { playerId: id, name: id.toUpperCase(), tokenHash: `h-${id}` });
  }

  private push<T extends EntryType>(e: LogEntry<T>): LogEntry<T> {
    const full = { ...e, term: this.term, offset: this.entries.length + 1 } as LogEntry<T>;
    this.entries.push(full);
    return full;
  }
}

export const PLAYERS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
