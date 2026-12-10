import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import pino from 'pino';
import { startCore, type Core } from '../../src/bootstrap/core';
import type { RawClusterConfig } from '../../src/cluster/cluster-config';
import type { LogEntry } from '../../src/shared/ports/action-log.port';
import type { ProcessedResult, SnapshotData } from '../../src/shared/ports/hooks.port';
import { allocTcpPorts, REAL_TCP_TIMING } from './tcp-ports';

jest.setTimeout(40_000);

/** Canonical JSON (sorted keys), as the game encodes its state for snapshots (docs/05 §5.4). */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
const sha256 = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

interface ToyState {
  players: Record<string, string>;
  lastOffset: number;
}

/**
 * Stand-in for GameNode: restores a snapshot, then applies only offsets after what it already has. The core
 * delivers the whole committed log from offset 1, so this skip rule is what keeps apply exactly-once.
 */
class ToyApp {
  state: ToyState = { players: {}, lastOffset: 0 };
  lastTerm = 0;
  /** Every offset the core delivered, and the ones actually applied (after the skip). */
  readonly delivered: number[] = [];
  readonly applied: number[] = [];
  readonly processed = new Map<string, ProcessedResult>();

  stateHash = (): string => sha256(stableJson(this.state));

  restore(snap: SnapshotData): void {
    if (typeof snap.state !== 'string') throw new Error('snapshot state is not canonical JSON');
    if (sha256(snap.state) !== snap.stateHash) throw new Error('snapshot hash mismatch');
    this.state = JSON.parse(snap.state) as ToyState;
    this.lastTerm = snap.lastIncludedTerm;
  }

  snapshot(): SnapshotData {
    const state = stableJson(this.state);
    return { lastIncludedOffset: this.state.lastOffset, lastIncludedTerm: this.lastTerm, state, stateHash: sha256(state) };
  }

  onCommitted = (entry: LogEntry): void => {
    this.delivered.push(entry.offset);
    if (entry.requestId) this.processed.set(entry.requestId, { offset: entry.offset, ok: true });
    if (entry.offset <= this.state.lastOffset) return;
    const players = { ...this.state.players };
    if (entry.type === 'PlayerJoined') {
      const payload = entry.payload as { playerId: string; name: string };
      players[payload.playerId] = payload.name;
    }
    this.state = { players, lastOffset: entry.offset };
    this.lastTerm = entry.term;
    this.applied.push(entry.offset);
  };
}

async function waitFor(predicate: () => boolean, timeoutMs: number, intervalMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
  }
  if (!predicate()) throw new Error(`Condition not met within ${timeoutMs}ms`);
}

/** `from, from+1, …` with no gap or repeat, reaching at least `until` (a later NoOp from a re-election is allowed). */
function expectContiguous(offsets: number[], from: number, until: number): void {
  expect(offsets).toEqual(Array.from({ length: offsets.length }, (_, i) => from + i));
  expect(offsets[offsets.length - 1]).toBeGreaterThanOrEqual(until);
}

interface NodeHarness {
  nodeId: number;
  dataDir: string;
  core: Core;
  app: ToyApp;
}

describe('CT-11 restart from disk (snapshot + log replay)', () => {
  const tempDirs: string[] = [];
  const activeCores = new Set<Core>();

  afterEach(async () => {
    const toStop = Array.from(activeCores);
    activeCores.clear();
    await Promise.all(toStop.map((core) => core.stop()));
    await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  async function setupClusterConfig(): Promise<{ rootDir: string; configPath: string }> {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-ct11-'));
    tempDirs.push(rootDir);
    const ports = allocTcpPorts(1, 3);
    const rawConfig: RawClusterConfig = {
      ...REAL_TCP_TIMING,
      phaseDeadlineMs: { NIGHT: 5000, DAY: 5000 },
      nodes: [1, 2, 3].map((id, idx) => ({
        id,
        host: '127.0.0.1',
        wsPort: 3001 + idx,
        rpcPort: ports[idx],
        adminPort: 5001 + idx,
      })),
    };
    const configPath = path.join(rootDir, 'cluster.json');
    await fs.writeFile(configPath, JSON.stringify(rawConfig), 'utf8');
    return { rootDir, configPath };
  }

  /** Boots a node the way main.ts + GameNode do: start the core, restore the snapshot (if any), then subscribe. */
  async function bootNode(
    nodeId: number,
    configPath: string,
    dataDir: string,
    onSnapshotDiscarded?: (reason: string) => void,
  ): Promise<NodeHarness> {
    const app = new ToyApp();
    const core = await startCore({
      nodeId,
      configPath,
      dataDir,
      lookupProcessed: (requestId) => app.processed.get(requestId),
      stateHash: app.stateHash,
      logger: pino({ level: 'silent' }),
      ...(onSnapshotDiscarded ? { onSnapshotDiscarded } : {}),
    });
    activeCores.add(core);
    const snap = await core.snapshots.load();
    if (snap) app.restore(snap);
    core.actionLog.onCommitted(app.onCommitted);
    return { nodeId, dataDir, core, app };
  }

  async function stopNode(node: NodeHarness): Promise<void> {
    activeCores.delete(node.core);
    await node.core.stop();
  }

  async function waitForReadyGm(nodes: NodeHarness[]): Promise<NodeHarness> {
    await waitFor(() => {
      const gms = nodes.filter((n) => n.core.status().role === 'GM' && n.core.status().ready);
      if (gms.length !== 1) return false;
      const { nodeId, term } = gms[0].core.status();
      return nodes.every((n) => n.core.status().leaderId === nodeId && n.core.status().term === term);
    }, 10_000);
    return nodes.find((n) => n.core.status().role === 'GM')!;
  }

  async function proposePlayers(gm: NodeHarness, from: number, count: number, prefix: string): Promise<number> {
    let last = 0;
    for (let idx = from; idx < from + count; idx++) {
      const res = await gm.core.actionLog.propose({
        type: 'PlayerJoined',
        requestId: `${prefix}-${idx}`,
        clientId: 'client-ct11',
        clientSeq: idx,
        payload: { playerId: `p-${idx}`, name: `Player-${idx}`, tokenHash: `hash-${idx}` },
      });
      last = res.offset;
    }
    return last;
  }

  /** Waits until every node reports the same stateHash at the same lastApplied (docs/10 invariant 4). */
  async function expectSameStateHash(cores: Core[]): Promise<void> {
    const view = () => cores.map((c) => `${c.status().lastApplied}:${c.status().stateHash}`);
    await waitFor(() => new Set(view()).size === 1, 10_000).catch(() => undefined);
    expect(new Set(view()).size).toBe(1);
  }

  /** 3 nodes; a backup snapshots mid-way, misses a batch while down, and the cluster commits up to the returned offset. */
  async function runUntilVictimDown(prefix: string) {
    const { rootDir, configPath } = await setupClusterConfig();
    const nodes = await Promise.all([1, 2, 3].map((id) => bootNode(id, configPath, path.join(rootDir, `node-${id}`))));
    const gm = await waitForReadyGm(nodes);
    const victim = nodes.find((n) => n.nodeId !== gm.nodeId)!;
    const live = nodes.filter((n) => n !== victim);

    const first = await proposePlayers(gm, 1, 4, prefix);
    await waitFor(() => nodes.every((n) => n.app.state.lastOffset >= first), 10_000);
    const snap = victim.app.snapshot();
    await victim.core.snapshots.save(snap);

    const second = await proposePlayers(gm, 5, 3, prefix);
    await waitFor(() => nodes.every((n) => n.app.state.lastOffset >= second), 10_000);
    expect(snap.lastIncludedOffset).toBeLessThan(victim.core.status().lastApplied);

    await stopNode(victim);
    const final = await proposePlayers(gm, 8, 3, prefix);
    await waitFor(() => live.every((n) => n.app.state.lastOffset >= final), 10_000);
    return { configPath, victim, live, snapOffset: snap.lastIncludedOffset, final };
  }

  it('CT-11-01 a restarted backup restores its snapshot, applies each later offset once, catches up and matches the stateHash', async () => {
    const { configPath, victim, live, snapOffset, final } = await runUntilVictimDown('ct11-01');

    const restarted = await bootNode(victim.nodeId, configPath, victim.dataDir);
    expect(restarted.core.actionLog.roleInfo().role).toBe('BACKUP');

    await waitFor(() => restarted.app.state.lastOffset >= final, 10_000);
    await expectSameStateHash([restarted.core, ...live.map((n) => n.core)]);

    // The core hands over the whole committed log from offset 1; the app applies only what the snapshot lacks
    // (applying starts at snapOffset + 1, so the state came from the snapshot, not from a replay).
    expectContiguous(restarted.app.delivered, 1, final);
    expectContiguous(restarted.app.applied, snapOffset + 1, final);
    expect(restarted.core.status().lastOffset).toBeGreaterThanOrEqual(final);
  });

  it('CT-11-02 a snapshot with a wrong stateHash is discarded with its reason and the node rebuilds from offset 1', async () => {
    const { configPath, victim, live, final } = await runUntilVictimDown('ct11-02');

    const file = path.join(victim.dataDir, 'snapshot.json');
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as SnapshotData;
    await fs.writeFile(file, JSON.stringify({ ...raw, stateHash: 'corrupted-hash-value' }), 'utf8');

    const reasons: string[] = [];
    const restarted = await bootNode(victim.nodeId, configPath, victim.dataDir, (reason) => reasons.push(reason));
    expect(reasons).toEqual(['snapshot.json stateHash does not match its state']);

    await waitFor(() => restarted.app.state.lastOffset >= final, 10_000);
    await expectSameStateHash([restarted.core, ...live.map((n) => n.core)]);
    expectContiguous(restarted.app.applied, 1, final);
  });
});
