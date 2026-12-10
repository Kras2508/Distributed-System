import { NotLeaderError, type ActionLogPort } from '../shared/ports/action-log.port';
import type { ProcessedLookup } from '../shared/ports/hooks.port';
import type { ForwardArgs, ForwardFailure, ForwardReply } from '../shared/types/envelope';

/** Dependencies required to construct `ForwardHandler`. */
export type ForwardHandlerDeps = {
  actionLog: ActionLogPort;
  lookupProcessed: ProcessedLookup;
};

function toRejectedReason(reason?: string): ForwardFailure {
  if (reason && reason.startsWith('REJECTED:')) {
    return reason as ForwardFailure;
  }
  return `REJECTED:${reason ?? 'UNKNOWN'}`;
}

/** Handles forwarded client commands on the GM with in-flight and committed requestId deduplication. */
export class ForwardHandler {
  private readonly actionLog: ActionLogPort;
  private readonly lookupProcessed: ProcessedLookup;
  private readonly inFlight = new Map<string, Promise<ForwardReply>>();

  constructor(deps: ForwardHandlerDeps) {
    this.actionLog = deps.actionLog;
    this.lookupProcessed = deps.lookupProcessed;
  }

  /**
   * Deduplicates by `requestId` (in-flight and already-committed), validates GM readiness,
   * and proposes the command to the replicated log.
   */
  handleForward(cmd: ForwardArgs): Promise<ForwardReply> {
    const reqId = cmd.requestId;
    if (reqId) {
      const existing = this.inFlight.get(reqId);
      if (existing) return existing;

      const prev = this.lookupProcessed(reqId);
      if (prev !== undefined) {
        return Promise.resolve({
          ok: prev.ok,
          offset: prev.offset,
          duplicate: true,
          ...(prev.ok ? {} : { reason: toRejectedReason(prev.reason) }),
        });
      }
    }

    const info = this.actionLog.roleInfo();
    if (info.role !== 'GM') {
      return Promise.resolve({ ok: false, reason: 'NOT_LEADER', leaderId: info.leaderId });
    }
    if (!info.ready) {
      return Promise.resolve({ ok: false, reason: 'NOT_READY', leaderId: info.leaderId });
    }

    const task = this.executeForward(cmd);
    if (reqId) {
      this.inFlight.set(reqId, task);
      const cleanup = () => {
        if (this.inFlight.get(reqId) === task) {
          this.inFlight.delete(reqId);
        }
      };
      task.then(cleanup, cleanup);
    }
    return task;
  }

  private async executeForward(cmd: ForwardArgs): Promise<ForwardReply> {
    try {
      const res = await this.actionLog.propose(cmd);
      if (cmd.requestId) {
        const processed = this.lookupProcessed(cmd.requestId);
        if (processed !== undefined) {
          return {
            ok: processed.ok,
            offset: processed.offset,
            ...(processed.ok ? {} : { reason: toRejectedReason(processed.reason) }),
          };
        }
      }
      return { ok: true, offset: res.offset };
    } catch (err: unknown) {
      if (err instanceof NotLeaderError) {
        return { ok: false, reason: err.reason, leaderId: err.leaderId };
      }
      throw err;
    }
  }
}
