/**
 * Keeps the most recent committed entries for GET /log, and the kill-after switch (docs/08 §8.3). Owner: Kras (KR-08a).
 */
import type { ActionLogPort, LogEntry, ProposedEntry } from '../shared/ports/action-log.port';

export class CommittedLog {
  private entries: LogEntry[] = [];

  /** lamportNow stamps entries that arrive without a lamport, once, at commit time (stable across /log calls). */
  constructor(private readonly lamportNow: () => number, private readonly max = 10_000) {}

  record(entry: LogEntry): void {
    this.entries.push(entry.lamport === undefined ? { ...entry, lamport: this.lamportNow() } : entry);
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
  }

  from(offset: number): LogEntry[] {
    return this.entries.filter((e) => e.offset >= offset);
  }
}

/**
 * Wraps an ActionLogPort so that, when armed with an entry type, the process exits right after the GM's propose of
 * that type has started (local append) — before the caller sees a commit. Used by POST /fault/kill-after.
 */
export class KillAfterSwitch {
  private armed: string | null = null;

  constructor(private readonly exit: (code: number) => void) {}

  arm(entryType: string | null): void {
    this.armed = entryType;
  }

  get current(): string | null {
    return this.armed;
  }

  wrap(log: ActionLogPort): ActionLogPort {
    return {
      propose: (entry: ProposedEntry) => {
        const info = log.roleInfo();
        const result = log.propose(entry);
        // Only a ready GM really appends; a not-ready GM or a backup rejects, so it must not die for nothing.
        if (this.armed !== null && entry.type === this.armed && info.role === 'GM' && info.ready) this.exit(1);
        return result;
      },
      onCommitted: (h) => log.onCommitted(h),
      onRoleChanged: (h) => log.onRoleChanged(h),
      lastApplied: () => log.lastApplied(),
      roleInfo: () => log.roleInfo(),
    };
  }
}
