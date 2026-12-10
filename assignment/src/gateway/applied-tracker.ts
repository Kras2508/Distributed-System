/**
 * Lets the gateway wait until this node has applied a given offset (KR-05c, FR-M8-05, read-your-writes).
 * The app calls notify(offset) right after apply; waiters resolve in offset order.
 */
export class AppliedTracker {
  private applied: number;
  private waiters: { offset: number; resolve: () => void }[] = [];

  constructor(initial = 0) {
    this.applied = initial;
  }

  get lastApplied(): number {
    return this.applied;
  }

  notify(offset: number): void {
    if (offset <= this.applied) return;
    this.applied = offset;
    const ready = this.waiters.filter((w) => w.offset <= offset);
    this.waiters = this.waiters.filter((w) => w.offset > offset);
    ready.forEach((w) => w.resolve());
  }

  /** Resolves once lastApplied ≥ offset (immediately if already true). */
  wait(offset: number): Promise<void> {
    if (offset <= this.applied) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ offset, resolve }));
  }

  /**
   * Like wait(), but gives up after `timeoutMs` on the given clock; true if the offset was applied.
   * A timed-out waiter is removed so isolated nodes do not accumulate waiters.
   */
  async waitUntil(offset: number, timeoutMs: number, clock: { sleep(ms: number): Promise<void> }): Promise<boolean> {
    if (offset <= this.applied) return true;
    let done = false;
    let resolveWaiter: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      resolveWaiter = resolve;
      this.waiters.push({ offset, resolve });
    }).then(() => (done = true));
    await Promise.race([reached, clock.sleep(timeoutMs)]);
    if (!done) this.waiters = this.waiters.filter((w) => w.resolve !== resolveWaiter);
    return done || offset <= this.applied;
  }

  pending(): number {
    return this.waiters.length;
  }
}
