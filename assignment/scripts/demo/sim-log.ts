/**
 * ActionLogPort of one simulated node (demo only, see sim-cluster.ts). The cluster decides what is committed and
 * when; this class only hands committed entries to the node's game in offset order and reports role changes.
 */
import type { ActionLogPort, LogEntry, ProposedEntry, ProposeResult, RoleInfo } from '../../src/shared/ports/action-log.port';

export interface Proposer {
  propose(from: number, entry: ProposedEntry): Promise<ProposeResult>;
}

export class SimLog implements ActionLogPort {
  private role: RoleInfo = { role: 'BACKUP', term: 0, leaderId: null, ready: false };
  private readonly commitHandlers: ((e: LogEntry) => void)[] = [];
  private readonly roleHandlers: ((r: RoleInfo) => void)[] = [];
  private delivering = false;

  constructor(
    private readonly cluster: Proposer,
    readonly id: number,
    /** Offset already contained in the snapshot this node restarted from. */
    private delivered: number,
  ) {}

  propose(entry: ProposedEntry): Promise<ProposeResult> {
    return this.cluster.propose(this.id, entry);
  }

  onCommitted(handler: (e: LogEntry) => void): void {
    this.commitHandlers.push(handler);
  }

  onRoleChanged(handler: (r: RoleInfo) => void): void {
    this.roleHandlers.push(handler);
  }

  lastApplied(): number {
    return this.delivered;
  }

  roleInfo(): RoleInfo {
    return { ...this.role };
  }

  /** Delivers entries[delivered .. upTo-1] (1-based offsets) in order; re-entrant calls are folded into the loop. */
  catchUp(entries: readonly LogEntry[], upTo = entries.length): void {
    if (this.delivering) return;
    this.delivering = true;
    try {
      while (this.delivered < Math.min(upTo, entries.length)) {
        const e = entries[this.delivered];
        this.delivered = e.offset;
        for (const h of this.commitHandlers) h(e);
      }
    } finally {
      this.delivering = false;
    }
  }

  setRole(next: RoleInfo): void {
    const r = this.role;
    if (r.role === next.role && r.term === next.term && r.leaderId === next.leaderId && r.ready === next.ready) return;
    this.role = { ...next };
    for (const h of this.roleHandlers) h({ ...next });
  }
}
