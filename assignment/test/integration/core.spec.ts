import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import pino from 'pino';
import { startCore, type Core, type CoreDeps } from '../../src/bootstrap/core';
import { createStatsClient, startStatsServer, type StatsServer } from '../../src/bootstrap/stats-rpc';
import { LamportClock } from '../../src/clock/lamport';
import { FaultInjector } from '../../src/transport/fault-injector';
import { RequestIds, RpcClient, TermGate } from '../../src/transport/rpc';
import { TcpTransport } from '../../src/transport/tcp-transport';
import type { RawClusterConfig } from '../../src/cluster/cluster-config';
import { MetaStore } from '../../src/cluster/meta-store';
import { LogStore } from '../../src/replication/log-store';
import { SnapshotStore } from '../../src/replication/snapshot-store';
import type { LogEntry } from '../../src/shared/ports/action-log.port';
import type { ProcessedResult } from '../../src/shared/ports/hooks.port';
import type { ForwardArgs } from '../../src/shared/types/envelope';
import { StatsParticipant, type StatsData } from '../../src/stats/stats-participant';
import { allocTcpPorts, REAL_TCP_TIMING } from './tcp-ports';

/** Test-only stand-in for the game's canonical JSON + sha256 state hash. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
const computeStateHash = (state: unknown): string =>
  crypto.createHash('sha256').update(stableJson(state), 'utf8').digest('hex');

jest.setTimeout(30_000);

async function waitFor(predicate: () => boolean, timeoutMs: number, intervalMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
  }
  if (!predicate()) {
    throw new Error(`Condition not met within ${timeoutMs}ms`);
  }
}

interface NodeHarness {
  nodeId: number;
  core: Core;
  committed: LogEntry[];
  processed: Map<string, ProcessedResult>;
}

describe('CT-CORE startCore wiring over real TCP (QB-07c; the CT-08 game run is game-cluster.spec.ts)', () => {
  const tempDirs: string[] = [];
  const activeCores: Core[] = [];

  afterEach(async () => {
    const toStop = activeCores.splice(0, activeCores.length);
    await Promise.all(toStop.map((core) => core.stop()));
    await Promise.all(
      tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  async function setupClusterConfig(withStats = false): Promise<{ rootDir: string; configPath: string }> {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-ctcore-'));
    tempDirs.push(rootDir);
    const ports = allocTcpPorts(0, 4);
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
      ...(withStats ? { stats: { host: '127.0.0.1', rpcPort: ports[3] } } : {}),
    };
    const configPath = path.join(rootDir, 'cluster.json');
    await fs.writeFile(configPath, JSON.stringify(rawConfig), 'utf8');
    return { rootDir, configPath };
  }

  async function bootNode(
    nodeId: number,
    configPath: string,
    dataDir: string,
    extra: Partial<CoreDeps> = {},
  ): Promise<NodeHarness> {
    const committed: LogEntry[] = [];
    const processed = new Map<string, ProcessedResult>();
    const core = await startCore({
      nodeId,
      configPath,
      dataDir,
      lookupProcessed: (requestId) => processed.get(requestId),
      stateHash: () => computeStateHash(committed.map((e) => ({ offset: e.offset, type: e.type }))),
      logger: pino({ level: 'silent' }),
      ...extra,
    });
    activeCores.push(core);

    core.actionLog.onCommitted((entry) => {
      committed.push(entry);
      if (entry.requestId) {
        processed.set(entry.requestId, { offset: entry.offset, ok: true });
      }
    });

    return { nodeId, core, committed, processed };
  }

  it('CT-CORE-01 elects 1 ready GM over real TCP, answers WhoIsGM, forwards commands, and deduplicates requestId', async () => {
    const { rootDir, configPath } = await setupClusterConfig();
    const nodes = await Promise.all(
      [1, 2, 3].map((id) => bootNode(id, configPath, path.join(rootDir, `node-${id}`))),
    );

    await waitFor(() => {
      const gms = nodes.filter((n) => {
        const s = n.core.status();
        return s.role === 'GM' && s.ready;
      });
      if (gms.length !== 1) return false;
      const gmStatus = gms[0].core.status();
      return nodes.every((n) => n.core.status().leaderId === gmStatus.nodeId && n.core.status().term === gmStatus.term);
    }, 10_000);

    const gm = nodes.find((n) => n.core.status().role === 'GM')!;
    const backup = nodes.find((n) => n.nodeId !== gm.nodeId)!;
    const gmStatus = gm.core.status();

    expect(gmStatus.ready).toBe(true);
    expect(gmStatus.leaderId).toBe(gm.nodeId);
    expect(gm.core.peers).toEqual([1, 2, 3].filter((id) => id !== gm.nodeId));
    expect(gm.core.stats).toBeUndefined(); // no `stats` entry in cluster.json

    const whoIsGmReply = await backup.core.forward.whoIsGM(gm.nodeId, 1000);
    expect(whoIsGmReply).toEqual({ leaderId: gm.nodeId, term: gmStatus.term });

    const cmd: ForwardArgs = {
      type: 'PlayerJoined',
      requestId: 'req-core-1',
      clientId: 'client-1',
      clientSeq: 1,
      payload: { playerId: 'p1', name: 'Alice', tokenHash: 'hash-p1' },
    };

    const forwardReply = await backup.core.forward.forward(gm.nodeId, cmd, 2000);
    expect(forwardReply.ok).toBe(true);
    expect(forwardReply.duplicate).toBeUndefined();
    const committedOffset = forwardReply.offset!;
    expect(committedOffset).toBeGreaterThanOrEqual(1);

    await waitFor(
      () => nodes.every((n) => n.core.status().lastApplied >= committedOffset && n.committed.length >= committedOffset),
      5000,
    );

    for (const node of nodes) {
      const offsets = node.committed.map((e) => e.offset);
      for (let i = 0; i < offsets.length; i++) {
        expect(offsets[i]).toBe(i + 1);
      }
      const entry = node.committed[committedOffset - 1];
      expect(entry.type).toBe('PlayerJoined');
      expect(entry.requestId).toBe('req-core-1');

      const st = node.core.status();
      expect(st.lastApplied).toBeGreaterThanOrEqual(committedOffset);
      expect(st.commitOffset).toBeGreaterThanOrEqual(committedOffset);
      expect(st.lastOffset).toBeGreaterThanOrEqual(committedOffset);
      expect(st.lamport).toBeGreaterThan(0);
      expect(st.stateHash).toBe(nodes[0].core.status().stateHash);
    }

    const dupReply = await backup.core.forward.forward(gm.nodeId, cmd, 2000);
    expect(dupReply).toEqual({ ok: true, offset: committedOffset, duplicate: true });

    // No sleep: commit a marker after the duplicate was answered. Any second append of req-core-1 would sit
    // before the marker, so once the marker is applied the log up to it is final.
    const marker = await backup.core.forward.forward(gm.nodeId, { ...cmd, requestId: 'req-core-marker', clientSeq: 2 }, 2000);
    expect(marker).toEqual({ ok: true, offset: committedOffset + 1 });
    await waitFor(() => gm.committed.length >= committedOffset + 1, 10_000);
    expect(gm.committed.filter((e) => e.requestId === 'req-core-1')).toHaveLength(1);
  });

  it('CT-CORE-02 replays the whole committed log from offset 1 even when a snapshot exists (2PC needs every entry)', async () => {
    const { rootDir, configPath } = await setupClusterConfig();
    const dataDir = path.join(rootDir, 'node-1');

    const meta = new MetaStore(dataDir);
    const log = new LogStore(dataDir);
    const snapshots = new SnapshotStore(dataDir);

    const entries: LogEntry[] = [
      { term: 1, offset: 1, type: 'NoOp', payload: {} },
      {
        term: 1,
        offset: 2,
        type: 'PlayerJoined',
        requestId: 'r-1',
        payload: { playerId: 'p1', name: 'Alice', tokenHash: 'h1' },
      },
      {
        term: 1,
        offset: 3,
        type: 'PlayerJoined',
        requestId: 'r-2',
        payload: { playerId: 'p2', name: 'Bob', tokenHash: 'h2' },
      },
    ];
    await log.append(entries);
    await meta.save({ currentTerm: 1, votedFor: 1, commitOffset: 3 });

    const state = stableJson({ players: ['p1'] });
    await snapshots.save({
      lastIncludedOffset: 2,
      lastIncludedTerm: 1,
      state,
      stateHash: crypto.createHash('sha256').update(state, 'utf8').digest('hex'),
    });

    const node1 = await bootNode(1, configPath, dataDir);

    // GameNode skips offsets its snapshot covers; the core still delivers them to every handler.
    expect(node1.committed.map((e) => e.offset)).toEqual([1, 2, 3]);
    expect((await node1.core.snapshots.load())?.lastIncludedOffset).toBe(2);
    expect(node1.core.status()).toMatchObject({ lastApplied: 3, commitOffset: 3, lastOffset: 3 });
  });

  it('CT-CORE-04 a commit handler that throws fail-stops the node through onFatal (it must not run on with a diverged state)', async () => {
    const { rootDir, configPath } = await setupClusterConfig();
    const dataDir = path.join(rootDir, 'node-1');
    const log = new LogStore(dataDir);
    await log.append([
      { term: 1, offset: 1, type: 'NoOp', payload: {} },
      { term: 1, offset: 2, type: 'PlayerJoined', requestId: 'r-1', payload: { playerId: 'p1', name: 'A', tokenHash: 'h1' } },
    ]);
    await new MetaStore(dataDir).save({ currentTerm: 1, votedFor: 1, commitOffset: 2 });

    const onFatal = jest.fn();
    const node1 = await bootNode(1, configPath, dataDir, { onFatal });
    expect(onFatal).not.toHaveBeenCalled();

    const boom = new Error('apply failed');
    node1.core.actionLog.onCommitted((entry) => {
      if (entry.offset === 2) throw boom;
    });
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal).toHaveBeenCalledWith(boom);
  });

  it('CT-CORE-03 core.stats runs PREPARE and the decision against the Stats service over TCP, stamped with the GM term', async () => {
    const { rootDir, configPath } = await setupClusterConfig(true);
    let data: StatsData | null = null;
    const participant = new StatsParticipant({
      load: async () => (data ? structuredClone(data) : null),
      save: async (d) => {
        data = structuredClone(d);
      },
    });
    const statsServer: StatsServer = await startStatsServer({ configPath, participant });
    try {
      const nodes = await Promise.all([1, 2, 3].map((id) => bootNode(id, configPath, path.join(rootDir, `node-${id}`))));
      await waitFor(() => nodes.some((n) => n.core.status().role === 'GM' && n.core.status().ready), 10_000);
      const gm = nodes.find((n) => n.core.status().role === 'GM')!;
      const stats = gm.core.stats!;
      expect(gm.core.peers).not.toContain(100); // Stats is a TCP peer, not a cluster member

      const result = { winner: 'WOLVES', gameEndedOffset: 7 };
      expect(await stats.prepare('game-7', result, 1000)).toBe('VOTE-COMMIT');
      expect(data!.pending).toEqual({ 'game-7': result });
      expect(await stats.decide('game-7', 'COMMIT', 1000)).toBe(true);
      expect(data!.committed).toEqual({ 'game-7': result });
      expect(statsServer.term()).toBe(gm.core.status().term);

      // Stats down: no reply reads as no vote / no ack, never as an exception.
      await statsServer.stop();
      expect(await stats.prepare('game-8', { winner: 'VILLAGE', gameEndedOffset: 9 }, 200)).toBeNull();
      expect(await stats.decide('game-8', 'ABORT', 200)).toBe(false);
    } finally {
      await statsServer.stop();
    }
  });

  it('CT-CORE-05 Stats drops PREPARE and decisions stamped with a term below the highest GM term seen, and an unknown vote reads as none', async () => {
    const { configPath } = await setupClusterConfig(true);
    const config = JSON.parse(await fs.readFile(configPath, 'utf8')) as RawClusterConfig;
    const prepared: string[] = [];
    const decided: string[] = [];
    const statsServer = await startStatsServer({
      configPath,
      participant: {
        prepare: async (txId) => {
          prepared.push(txId);
          return (txId === 'odd' ? 'MAYBE' : 'VOTE-COMMIT') as 'VOTE-COMMIT';
        },
        decide: async (txId) => {
          decided.push(txId);
          return 'ACK' as const;
        },
      },
    });

    // Node 1's RPC endpoint with a term the test sets: GM of term 5, then a deposed GM still at term 3.
    let term = 5;
    const self = config.nodes[0];
    const transport = new TcpTransport({
      selfId: self.id,
      host: self.host,
      rpcPort: self.rpcPort,
      peers: [{ id: 100, host: '127.0.0.1', rpcPort: config.stats!.rpcPort }],
      faultInjector: new FaultInjector({ selfId: self.id, seed: 1 }),
    });
    const termGate = new TermGate({ currentTerm: () => term, onHigherTerm: () => undefined });
    const rpc = new RpcClient({ selfId: self.id, transport, clock: new LamportClock(), termGate, requestIds: new RequestIds(self.id) });
    const stats = createStatsClient(rpc, 100);
    await transport.start();
    try {
      expect(await stats.prepare('g-5', { winner: 'WOLVES', gameEndedOffset: 5 }, 2000)).toBe('VOTE-COMMIT');
      expect(statsServer.term()).toBe(5);

      term = 3;
      expect(await stats.prepare('g-3', { winner: 'VILLAGE', gameEndedOffset: 3 }, 300)).toBeNull();
      expect(await stats.decide('g-5', 'ABORT', 300)).toBe(false);
      expect(prepared).toEqual(['g-5']); // the stale requests never reached the participant
      expect(decided).toEqual([]);
      expect(statsServer.term()).toBe(5);

      term = 5;
      expect(await stats.decide('g-5', 'COMMIT', 2000)).toBe(true);
      expect(await stats.prepare('odd', { winner: 'WOLVES', gameEndedOffset: 9 }, 2000)).toBeNull();
      expect(prepared).toEqual(['g-5', 'odd']);
      expect(decided).toEqual(['g-5']);
    } finally {
      await transport.stop();
      await statsServer.stop();
    }
  });
});
