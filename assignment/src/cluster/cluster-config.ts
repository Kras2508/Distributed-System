import { readFile } from 'node:fs/promises';
import type { NodeId } from '../shared/types/envelope';

export interface NodeInfo {
  id: NodeId;
  host: string;
  wsPort: number;
  rpcPort: number;
  adminPort: number;
}

/** The Stats service (2PC participant, Could): reached over the same TCP RPC as the nodes (docs/03, port 4100). */
export interface StatsEndpoint {
  /** NodeId it uses in envelopes; must differ from every node id (default 100). */
  id: NodeId;
  host: string;
  rpcPort: number;
}

export const DEFAULT_STATS_ID = 100;

export interface PhaseDeadlineConfig {
  NIGHT: number;
  DAY: number;
}

export interface RawClusterConfig {
  heartbeatMs: number;
  electionTimeoutMs: [number, number];
  rpcTimeoutMs: number;
  phaseDeadlineMs: PhaseDeadlineConfig;
  nodes: NodeInfo[];
  /** Optional: without it the cluster runs without the Stats service. */
  stats?: { id?: NodeId; host: string; rpcPort: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertPositiveNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid cluster config: ${field} must be a positive number`);
  }
  return value;
}

function assertPort(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Invalid cluster config: ${field} must be an integer port in [1, 65535]`);
  }
  return value;
}

function parseNodeInfo(raw: unknown, index: number): NodeInfo {
  if (!isRecord(raw)) {
    throw new Error(`Invalid cluster config: nodes[${index}] must be an object`);
  }
  if (typeof raw.id !== 'number' || !Number.isInteger(raw.id)) {
    throw new Error(`Invalid cluster config: nodes[${index}].id must be an integer`);
  }
  if (typeof raw.host !== 'string' || raw.host.trim().length === 0) {
    throw new Error(`Invalid cluster config: nodes[${index}].host must be a non-empty string`);
  }
  return {
    id: raw.id,
    host: raw.host,
    wsPort: assertPort(raw.wsPort, `nodes[${index}].wsPort`),
    rpcPort: assertPort(raw.rpcPort, `nodes[${index}].rpcPort`),
    adminPort: assertPort(raw.adminPort, `nodes[${index}].adminPort`),
  };
}

function parseStats(raw: unknown): StatsEndpoint {
  if (!isRecord(raw)) throw new Error('Invalid cluster config: stats must be an object');
  const id = raw.id ?? DEFAULT_STATS_ID;
  if (typeof id !== 'number' || !Number.isInteger(id)) throw new Error('Invalid cluster config: stats.id must be an integer');
  if (typeof raw.host !== 'string' || raw.host.trim().length === 0) {
    throw new Error('Invalid cluster config: stats.host must be a non-empty string');
  }
  return { id, host: raw.host, rpcPort: assertPort(raw.rpcPort, 'stats.rpcPort') };
}

function parseRawConfig(raw: unknown): RawClusterConfig {
  if (!isRecord(raw)) {
    throw new Error('Invalid cluster config: expected an object');
  }
  const heartbeatMs = assertPositiveNumber(raw.heartbeatMs, 'heartbeatMs');
  const rpcTimeoutMs = assertPositiveNumber(raw.rpcTimeoutMs, 'rpcTimeoutMs');

  if (!Array.isArray(raw.electionTimeoutMs) || raw.electionTimeoutMs.length !== 2) {
    throw new Error('Invalid cluster config: electionTimeoutMs must be a [min, max] tuple');
  }
  const minTimeout = assertPositiveNumber(raw.electionTimeoutMs[0], 'electionTimeoutMs[0]');
  const maxTimeout = assertPositiveNumber(raw.electionTimeoutMs[1], 'electionTimeoutMs[1]');
  if (minTimeout > maxTimeout) {
    throw new Error('Invalid cluster config: electionTimeoutMs[0] must be <= electionTimeoutMs[1]');
  }
  if (heartbeatMs >= minTimeout) {
    throw new Error('Invalid cluster config: heartbeatMs must be < electionTimeoutMs[0]');
  }

  if (!isRecord(raw.phaseDeadlineMs)) {
    throw new Error('Invalid cluster config: phaseDeadlineMs must be an object');
  }
  const phaseDeadlineMs: PhaseDeadlineConfig = {
    NIGHT: assertPositiveNumber(raw.phaseDeadlineMs.NIGHT, 'phaseDeadlineMs.NIGHT'),
    DAY: assertPositiveNumber(raw.phaseDeadlineMs.DAY, 'phaseDeadlineMs.DAY'),
  };

  if (!Array.isArray(raw.nodes) || raw.nodes.length < 1) {
    throw new Error('Invalid cluster config: nodes must be a non-empty array');
  }
  const nodes = raw.nodes.map((entry, idx) => parseNodeInfo(entry, idx));
  const stats = raw.stats === undefined ? undefined : parseStats(raw.stats);

  return {
    heartbeatMs,
    electionTimeoutMs: [minTimeout, maxTimeout],
    rpcTimeoutMs,
    phaseDeadlineMs,
    nodes,
    ...(stats ? { stats } : {}),
  };
}

/**
 * Validated static cluster membership and timing configuration for a node.
 */
export class ClusterConfig {
  public readonly self: NodeInfo;
  public readonly peers: readonly NodeInfo[];
  public readonly allNodes: readonly NodeInfo[];
  public readonly heartbeatMs: number;
  public readonly electionTimeoutMs: readonly [number, number];
  public readonly rpcTimeoutMs: number;
  public readonly phaseDeadlineMs: Readonly<PhaseDeadlineConfig>;
  /** The Stats service, if configured. */
  public readonly stats: Readonly<StatsEndpoint> | null;

  private readonly nodesById: Map<NodeId, NodeInfo>;

  private constructor(parsed: RawClusterConfig, selfId: NodeId) {
    const byId = new Map<NodeId, NodeInfo>();
    for (const node of parsed.nodes) {
      if (byId.has(node.id)) {
        throw new Error(`Invalid cluster config: duplicate node id ${node.id}`);
      }
      byId.set(node.id, Object.freeze({ ...node }));
    }

    const stats = parsed.stats ? { id: parsed.stats.id ?? DEFAULT_STATS_ID, host: parsed.stats.host, rpcPort: parsed.stats.rpcPort } : null;
    if (stats && byId.has(stats.id)) {
      throw new Error(`Invalid cluster config: stats.id ${stats.id} is also a node id`);
    }

    const self = byId.get(selfId);
    if (!self) {
      throw new Error(`Invalid cluster config: selfId ${selfId} not found in nodes`);
    }

    this.nodesById = byId;
    this.self = self;
    this.allNodes = Object.freeze([...byId.values()]);
    this.peers = Object.freeze(this.allNodes.filter((node) => node.id !== selfId));
    this.heartbeatMs = parsed.heartbeatMs;
    this.electionTimeoutMs = Object.freeze([parsed.electionTimeoutMs[0], parsed.electionTimeoutMs[1]] as const);
    this.rpcTimeoutMs = parsed.rpcTimeoutMs;
    this.phaseDeadlineMs = Object.freeze({ ...parsed.phaseDeadlineMs });
    this.stats = stats ? Object.freeze(stats) : null;
  }

  /** Loads the config as seen by the Stats service: the nodes it answers, and its own endpoint. */
  static async statsFromFile(filePath: string): Promise<{ stats: Readonly<StatsEndpoint>; nodes: readonly NodeInfo[] }> {
    const parsed = parseRawConfig(JSON.parse(await readFile(filePath, 'utf8')));
    const config = new ClusterConfig(parsed, parsed.nodes[0].id);
    if (!config.stats) throw new Error('Invalid cluster config: no stats endpoint');
    return { stats: config.stats, nodes: config.allNodes };
  }

  /**
   * Loads and validates cluster configuration from a JSON file.
   */
  static async fromFile(filePath: string, selfId: NodeId): Promise<ClusterConfig> {
    const rawText = await readFile(filePath, 'utf8');
    const parsed: unknown = JSON.parse(rawText);
    return ClusterConfig.fromObject(parsed, selfId);
  }

  /**
   * Validates a parsed configuration object and builds a `ClusterConfig` for `selfId`.
   */
  static fromObject(raw: unknown, selfId: NodeId): ClusterConfig {
    const parsed = parseRawConfig(raw);
    return new ClusterConfig(parsed, selfId);
  }

  /**
   * Returns majority quorum size (`Math.floor(allNodes.length / 2) + 1`).
   */
  quorum(): number {
    return Math.floor(this.allNodes.length / 2) + 1;
  }

  /**
   * Looks up a cluster node by ID.
   */
  getNode(id: NodeId): NodeInfo | undefined {
    return this.nodesById.get(id);
  }
}
