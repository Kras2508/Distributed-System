import type { ActionLogPort, RoleInfo } from '../shared/ports/action-log.port';

export type ClusterStatus = 'ok' | 'waiting';

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * Tells this node's clients whether the cluster can serve commands (KR-05c, docs/08 §8.2 ClusterStatus):
 * after `graceMs` without a known GM it reports 'waiting'; as soon as a GM is known again it reports 'ok'.
 * Only changes are reported, so clients are not flooded during an election.
 */
export class ClusterWatch {
  private status: ClusterStatus = 'ok';
  private timer: unknown = null;

  constructor(
    private readonly emit: (status: ClusterStatus) => void,
    private readonly timers: Timers,
    private readonly graceMs = 1000,
  ) {}

  attach(log: ActionLogPort): void {
    log.onRoleChanged((info) => this.onRole(info));
    this.onRole(log.roleInfo());
  }

  current(): ClusterStatus {
    return this.status;
  }

  stop(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  private onRole(info: RoleInfo): void {
    const hasGm = info.role === 'GM' ? info.ready : info.leaderId !== null;
    if (hasGm) {
      this.stop();
      this.set('ok');
    } else if (this.timer === null && this.status === 'ok') {
      this.timer = this.timers.setTimeout(() => {
        this.timer = null;
        this.set('waiting');
      }, this.graceMs);
    }
  }

  private set(status: ClusterStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.emit(status);
  }
}
