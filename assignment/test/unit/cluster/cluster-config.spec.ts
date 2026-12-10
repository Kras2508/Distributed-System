import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ClusterConfig, DEFAULT_STATS_ID, type RawClusterConfig } from '../../../src/cluster/cluster-config';

// Requirement FR-M2-01 (ClusterConfig)
describe('UT-M2-01 ClusterConfig', () => {
  it('UT-M2-01-01 loads real config/cluster.json, checks quorum=3, peers, and getNode', async () => {
    const configPath = path.resolve(__dirname, '../../../config/cluster.json');
    const cfg = await ClusterConfig.fromFile(configPath, 2);

    expect(cfg.self).toEqual({ id: 2, host: 'node-2', wsPort: 3002, rpcPort: 4002, adminPort: 5002 });
    expect(cfg.allNodes).toHaveLength(5);
    expect(cfg.peers.map((p) => p.id)).toEqual([1, 3, 4, 5]);
    expect(cfg.quorum()).toBe(3);
    expect(cfg.heartbeatMs).toBe(300);
    expect(cfg.electionTimeoutMs).toEqual([1500, 3000]);
    expect(cfg.rpcTimeoutMs).toBe(1500);
    expect(cfg.phaseDeadlineMs).toEqual({ NIGHT: 30000, DAY: 60000 });
    expect(cfg.getNode(4)?.rpcPort).toBe(4004);
    expect(cfg.getNode(99)).toBeUndefined();
  });

  it('UT-M2-01-02 computes quorum=2 for 3 nodes and validates selfId, duplicates, and fields', () => {
    const base: RawClusterConfig = {
      heartbeatMs: 300,
      electionTimeoutMs: [1500, 3000],
      rpcTimeoutMs: 500,
      phaseDeadlineMs: { NIGHT: 30000, DAY: 60000 },
      nodes: [
        { id: 1, host: 'n1', wsPort: 3001, rpcPort: 4001, adminPort: 5001 },
        { id: 2, host: 'n2', wsPort: 3002, rpcPort: 4002, adminPort: 5002 },
        { id: 3, host: 'n3', wsPort: 3003, rpcPort: 4003, adminPort: 5003 },
      ],
    };

    const cfg = ClusterConfig.fromObject(base, 1);
    expect(cfg.quorum()).toBe(2);
    expect(cfg.peers.map((p) => p.id)).toEqual([2, 3]);

    expect(() => ClusterConfig.fromObject(base, 99)).toThrow(/selfId 99/);
    expect(() =>
      ClusterConfig.fromObject({ ...base, nodes: [base.nodes[0], base.nodes[0]] }, 1),
    ).toThrow(/duplicate node id/);
    expect(() => ClusterConfig.fromObject({ ...base, nodes: [] }, 1)).toThrow(/non-empty array/);
    expect(() => ClusterConfig.fromObject({ ...base, heartbeatMs: 0 }, 1)).toThrow(/heartbeatMs/);
    expect(() => ClusterConfig.fromObject({ ...base, electionTimeoutMs: [3000, 1500] }, 1)).toThrow(
      /electionTimeoutMs/,
    );
    expect(() => ClusterConfig.fromObject({ ...base, phaseDeadlineMs: null }, 1)).toThrow(/phaseDeadlineMs/);
    expect(() =>
      ClusterConfig.fromObject({ ...base, nodes: [{ ...base.nodes[0], rpcPort: 70000 }] }, 1),
    ).toThrow(/rpcPort/);
    expect(() =>
      ClusterConfig.fromObject({ ...base, nodes: [{ ...base.nodes[0], wsPort: 0 }] }, 1),
    ).toThrow(/wsPort/);
    expect(() => ClusterConfig.fromObject({ ...base, heartbeatMs: 1500 }, 1)).toThrow(
      /heartbeatMs must be < electionTimeoutMs\[0\]/,
    );
    expect(() => ClusterConfig.fromObject({ ...base, heartbeatMs: 2000 }, 1)).toThrow(
      /heartbeatMs must be < electionTimeoutMs\[0\]/,
    );
    expect(() => ClusterConfig.fromObject('bad', 1)).toThrow(/expected an object/);
  });

  it('UT-M2-01-03 freezes public arrays and config objects to prevent runtime mutation', () => {
    const cfg = ClusterConfig.fromObject(
      {
        heartbeatMs: 300,
        electionTimeoutMs: [1500, 3000],
        rpcTimeoutMs: 500,
        phaseDeadlineMs: { NIGHT: 30000, DAY: 60000 },
        nodes: [
          { id: 1, host: 'n1', wsPort: 3001, rpcPort: 4001, adminPort: 5001 },
          { id: 2, host: 'n2', wsPort: 3002, rpcPort: 4002, adminPort: 5002 },
        ],
      },
      1,
    );

    expect(Object.isFrozen(cfg.allNodes)).toBe(true);
    expect(Object.isFrozen(cfg.peers)).toBe(true);
    expect(Object.isFrozen(cfg.electionTimeoutMs)).toBe(true);
    expect(Object.isFrozen(cfg.phaseDeadlineMs)).toBe(true);
    expect(Object.isFrozen(cfg.self)).toBe(true);
  });

  it('UT-M2-01-04 parses the optional stats endpoint (default id 100) and rejects a bad or clashing one', async () => {
    const base = {
      heartbeatMs: 300,
      electionTimeoutMs: [1500, 3000],
      rpcTimeoutMs: 500,
      phaseDeadlineMs: { NIGHT: 30000, DAY: 60000 },
      nodes: [
        { id: 1, host: 'n1', wsPort: 3001, rpcPort: 4001, adminPort: 5001 },
        { id: 2, host: 'n2', wsPort: 3002, rpcPort: 4002, adminPort: 5002 },
      ],
    };
    expect(ClusterConfig.fromObject(base, 1).stats).toBeNull();
    const cfg = ClusterConfig.fromObject({ ...base, stats: { host: 'stats', rpcPort: 4100 } }, 1);
    expect(cfg.stats).toEqual({ id: DEFAULT_STATS_ID, host: 'stats', rpcPort: 4100 });
    expect(Object.isFrozen(cfg.stats)).toBe(true);
    expect(cfg.peers.map((p) => p.id)).toEqual([2]); // Stats is never a Raft peer
    expect(ClusterConfig.fromObject({ ...base, stats: { id: 7, host: 's', rpcPort: 4100 } }, 1).stats?.id).toBe(7);

    expect(() => ClusterConfig.fromObject({ ...base, stats: 'stats:4100' }, 1)).toThrow('stats must be an object');
    expect(() => ClusterConfig.fromObject({ ...base, stats: { id: 1.5, host: 's', rpcPort: 4100 } }, 1)).toThrow('stats.id');
    expect(() => ClusterConfig.fromObject({ ...base, stats: { host: ' ', rpcPort: 4100 } }, 1)).toThrow('stats.host');
    expect(() => ClusterConfig.fromObject({ ...base, stats: { host: 's', rpcPort: 0 } }, 1)).toThrow('stats.rpcPort');
    expect(() => ClusterConfig.fromObject({ ...base, stats: { id: 2, host: 's', rpcPort: 4100 } }, 1)).toThrow(
      'stats.id 2 is also a node id',
    );

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-cfg-'));
    try {
      const withStats = path.join(dir, 'with.json');
      await fs.writeFile(withStats, JSON.stringify({ ...base, stats: { host: 'stats', rpcPort: 4100 } }));
      const seen = await ClusterConfig.statsFromFile(withStats);
      expect(seen.stats).toEqual({ id: 100, host: 'stats', rpcPort: 4100 });
      expect(seen.nodes.map((n) => n.id)).toEqual([1, 2]);
      const without = path.join(dir, 'without.json');
      await fs.writeFile(without, JSON.stringify(base));
      await expect(ClusterConfig.statsFromFile(without)).rejects.toThrow('no stats endpoint');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
