/**
 * Fixed TCP ports for the real-TCP cluster specs (CT-CORE, CT-11).
 *
 * Ports come from 20000–29999, below the OS ephemeral range (Linux 32768+, Windows/macOS 49152+), so no
 * `listen(0)` anywhere can take them, and nothing is reserved then released before `startCore` binds it.
 * Each jest worker owns a 1000-port band (JEST_WORKER_ID), each spec file its own `block` of 200 inside the
 * band, and each call gets fresh ports, so no two clusters ever share a port within a run.
 */
const BASE = 20_000;
const BAND = 1_000;
const BLOCK = 200;
const next = new Map<number, number>();

export function allocTcpPorts(block: number, count: number): number[] {
  if (block < 0 || block >= BAND / BLOCK) throw new Error(`port block ${block} out of range`);
  const worker = Number(process.env.JEST_WORKER_ID ?? '1') % (10_000 / BAND);
  const used = next.get(block) ?? 0;
  if (used + count > BLOCK) throw new Error(`port block ${block} exhausted`);
  next.set(block, used + count);
  const first = BASE + worker * BAND + block * BLOCK + used;
  return Array.from({ length: count }, (_, i) => first + i);
}

/** Cluster timing for real-TCP specs: a backup only runs for GM after 1–2 s of silence, far above any GC or
 * fsync pause, so the tests' "one GM for the whole test" premise does not hinge on scheduler luck. */
export const REAL_TCP_TIMING = { heartbeatMs: 50, electionTimeoutMs: [1000, 2000] as [number, number], rpcTimeoutMs: 500 };
