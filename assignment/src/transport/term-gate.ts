/** Term state of a node: the persisted current term and the step that raises it (QB-04/05). */
export interface TermGuard {
  currentTerm(): number;
  /** Persists `term` (votedFor cleared) and steps down. Called through a TermGate only with `term > currentTerm()`. */
  onHigherTerm(term: number): Promise<void> | void;
}

/**
 * Serializes every term check and raise of one node (FR-M3-05). RpcServer (requests) and RpcClient
 * (replies) must share one gate: each step then compares against the term left by every earlier step,
 * so two overlapping raises (say to 7 from a reply and to 8 from a request) run one after the other,
 * the 7 is skipped once 8 is in place, and the term is never rewound.
 */
export class TermGate implements TermGuard {
  private readonly guard: TermGuard;
  private tail: Promise<void> = Promise.resolve();

  constructor(guard: TermGuard) {
    this.guard = guard;
  }

  /** Returns `guard` if it is already a gate, otherwise wraps it in a new one. */
  static of(guard: TermGuard): TermGate {
    return guard instanceof TermGate ? guard : new TermGate(guard);
  }

  currentTerm(): number {
    return this.guard.currentTerm();
  }

  /** Queued: raises to `term` only if it is still higher once all earlier steps have finished. */
  onHigherTerm(term: number): Promise<void> {
    return this.run(async () => {
      await this.raiseNow(term);
    });
  }

  /**
   * Runs `step` after every earlier queued step. `step` may call `raiseNow` but must not await
   * `onHigherTerm`/`run` of this gate (it would wait for itself). A failing step does not block later ones.
   */
  run<T>(step: () => Promise<T>): Promise<T> {
    const result = this.tail.then(step);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Raises to `term` if higher; true if raised. Only for use inside `run`. */
  async raiseNow(term: number): Promise<boolean> {
    if (term <= this.guard.currentTerm()) return false;
    await this.guard.onHigherTerm(term);
    return true;
  }
}
