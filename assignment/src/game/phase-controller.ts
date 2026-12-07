import type { ActionLogPort, LogEntry, ProposedEntry } from '../shared/ports/action-log.port';
import type { EntryType } from '../shared/types/entries';
import type { GameState } from './game-state';
import { NightResolver } from './night-resolver';
import { VoteTallier } from './vote-tallier';
import { WinChecker } from './win-checker';

/** Local timers of the GM (ADR-04). The only part of src/game allowed to use time (test AT-P-01 exempts this file). */
export interface PhaseTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PhaseControllerDeps {
  actionLog: ActionLogPort;
  /** Current applied state of this node. */
  state: () => GameState;
  deadlines: { NIGHT: number; DAY: number };
  timers: PhaseTimers;
  onError?: (err: unknown) => void;
  /** Called right after a proposal is handed to the log (admin kill-after demo, docs/08 §8.3). */
  onProposed?: (type: EntryType) => void;
}

const NIGHT_ROLES = new Set(['WOLF', 'GUARD', 'SEER']);

/**
 * Drives the game forward on the GM only (KR-07, FR-M6-01/02/04, FR-M7-06/08, ADR-03, ADR-04).
 * It never changes state itself: it proposes entries, and state changes when they commit and apply.
 * Every step is derived from the applied state, so a new GM can always continue where the old one stopped.
 */
export class PhaseController {
  private timer: unknown = null;
  private readonly inflight = new Set<string>();
  private readonly nightResolver = new NightResolver();
  private readonly tallier = new VoteTallier();
  private readonly winChecker = new WinChecker();

  constructor(private readonly deps: PhaseControllerDeps) {}

  /** Subscribe to role changes: becoming a ready GM (NoOp committed) triggers recovery (ADR-03). */
  attach(): void {
    this.deps.actionLog.onRoleChanged((info) => {
      if (info.role === 'GM' && info.ready) this.recover();
      else this.clearTimer();
    });
    if (this.isServingGm()) this.recover();
  }

  /** Called by the node after every committed entry is applied (on every node; acts only on the GM). */
  onApplied(_entry: LogEntry): void {
    if (this.isServingGm()) this.step();
  }

  /** Re-derives the next step from the applied state; restarts the phase timer with a full deadline (ADR-04). */
  recover(): void {
    this.clearTimer();
    this.inflight.clear();
    this.step();
  }

  stop(): void {
    this.clearTimer();
  }

  private isServingGm(): boolean {
    const info = this.deps.actionLog.roleInfo();
    return info.role === 'GM' && info.ready;
  }

  private step(): void {
    const s = this.deps.state();
    if (s.phase === 'ENDED' || s.seed === null) return;
    if (s.phase === 'LOBBY') return this.startPhase('NIGHT', 1);
    const night = s.phase === 'NIGHT';
    const done = night ? s.resolvedNightRounds.has(s.round) : s.talliedDayRounds.has(s.round);
    if (done) return this.afterResult(s);
    if (s.phaseClosed) return this.proposeResult(s);
    this.armTimer(s);
    if (this.allActed(s)) this.propose(`close:${s.phase}:${s.round}`, { type: 'PhaseClosed', payload: { phase: s.phase, round: s.round, reason: 'all' } });
  }

  private afterResult(s: GameState): void {
    this.clearTimer();
    const winner = this.winChecker.check(s.players.values());
    if (winner) return this.propose('end', { type: 'GameEnded', payload: { winner } });
    if (s.phase === 'NIGHT') this.startPhase('DAY', s.round);
    else this.startPhase('NIGHT', s.round + 1);
  }

  private proposeResult(s: GameState): void {
    this.clearTimer();
    if (s.phase === 'NIGHT') {
      this.propose(`result:NIGHT:${s.round}`, { type: 'NightResolved', payload: this.nightResolver.resolve(s) });
    } else {
      this.propose(`result:DAY:${s.round}`, { type: 'VoteTallied', payload: this.tallier.tally(s.round, s.votes) });
    }
  }

  private startPhase(phase: 'NIGHT' | 'DAY', round: number): void {
    this.propose(`start:${phase}:${round}`, { type: 'PhaseStarted', payload: { phase, round, deadlineMs: this.deps.deadlines[phase] } });
  }

  /** Barrier (FR-M6-01): every living player with a night role acted / every living player voted. */
  private allActed(s: GameState): boolean {
    const alive = [...s.players.values()].filter((p) => p.alive);
    if (s.phase === 'NIGHT') return alive.filter((p) => p.role !== null && NIGHT_ROLES.has(p.role)).every((p) => s.nightActions.has(p.playerId));
    return alive.every((p) => s.votes.has(p.playerId));
  }

  private armTimer(s: GameState): void {
    // One timer per open phase: it is cleared whenever the phase closes, the result applies, or the role is lost.
    if (this.timer !== null) return;
    const key = `${s.phase}:${s.round}`;
    const phase = s.phase as 'NIGHT' | 'DAY';
    this.timer = this.deps.timers.setTimeout(() => {
      this.timer = null;
      if (this.isServingGm()) this.propose(`close:${key}`, { type: 'PhaseClosed', payload: { phase, round: s.round, reason: 'timeout' } });
    }, s.phaseDeadlineMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.deps.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  /** One proposal per step at a time; apply also ignores duplicates, so a lost race is harmless. */
  private propose(key: string, entry: ProposedEntry): void {
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    const pending = this.deps.actionLog.propose(entry);
    this.deps.onProposed?.(entry.type);
    pending.then(
      () => this.inflight.delete(key),
      (err: unknown) => {
        this.inflight.delete(key);
        this.deps.onError?.(err);
      },
    );
  }
}
