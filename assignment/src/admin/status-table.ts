import type { NodeId } from '../shared/types/envelope';
import type { NodeStatus } from '../shared/types/status';

export interface NodeEndpoint {
  nodeId: NodeId;
  baseUrl: string;
}

export interface NodeStatusRow {
  nodeId: NodeId;
  status: NodeStatus | null;
  error?: string;
}

export type StatusFetchFn = (
  url: string,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface RenderOptions {
  color?: boolean;
}

const HEADERS = ['NODE', 'ROLE', 'TERM', 'LEADER', 'COMMIT', 'APPLIED', 'HASH'] as const;
const ANSI_GREEN = '\x1b[32m';
const ANSI_RESET = '\x1b[0m';
const COL_GAP = '  ';
const DEFAULT_TIMEOUT_MS = 2000;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isFiniteInteger = (value: unknown): value is number =>
  isFiniteNumber(value) && Number.isInteger(value);

function isValidPeer(
  peer: unknown,
): peer is NodeStatus['peers'][number] {
  if (typeof peer !== 'object' || peer === null || Array.isArray(peer)) {
    return false;
  }
  const entry = peer as Record<string, unknown>;
  return (
    isFiniteNumber(entry.nodeId) &&
    (entry.status === 'alive' || entry.status === 'suspected') &&
    isFiniteNumber(entry.lastHeardMs)
  );
}

/**
 * Validates that an unknown JSON payload conforms to the fields required of `NodeStatus`.
 */
export function isValidNodeStatus(payload: unknown): payload is NodeStatus {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return false;
  }
  const p = payload as Record<string, unknown>;
  return (
    isFiniteInteger(p.nodeId) &&
    (p.role === 'BACKUP' || p.role === 'CANDIDATE' || p.role === 'GM') &&
    isFiniteNumber(p.term) &&
    (p.leaderId === null || isFiniteNumber(p.leaderId)) &&
    typeof p.ready === 'boolean' &&
    isFiniteNumber(p.lastOffset) &&
    isFiniteNumber(p.commitOffset) &&
    isFiniteNumber(p.lastApplied) &&
    typeof p.stateHash === 'string' &&
    isFiniteNumber(p.lamport) &&
    Array.isArray(p.peers) &&
    p.peers.every(isValidPeer)
  );
}

/**
 * Fetches `/status` concurrently across cluster nodes and formats an aligned status table.
 */
export class StatusTable {
  async fetchStatuses(
    nodes: NodeEndpoint[],
    fetchFn: StatusFetchFn,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<NodeStatusRow[]> {
    return Promise.all(nodes.map((node) => this.fetchOne(node, fetchFn, timeoutMs)));
  }

  render(rows: NodeStatusRow[], opts?: RenderOptions): string {
    const useColor = opts?.color !== false;
    const sorted = [...rows].sort((a, b) => a.nodeId - b.nodeId);
    const cellRows = sorted.map((row) => this.toCells(row));

    const widths = HEADERS.map((header, idx) =>
      Math.max(header.length, ...cellRows.map((cells) => cells[idx].length)),
    );

    const headerLine = this.formatRow([...HEADERS], widths).trimEnd();
    const sepLine = widths.map((w) => '-'.repeat(w)).join(COL_GAP);

    const bodyLines = sorted.map((row, idx) => {
      const base = this.formatRow(cellRows[idx], widths);
      const errSuffix =
        row.status === null && row.error
          ? `${COL_GAP}(${row.error.replace(/\s+/g, ' ').trim()})`
          : '';
      const line = errSuffix ? `${base}${errSuffix}` : base.trimEnd();
      if (useColor && row.status?.role === 'GM') {
        return `${ANSI_GREEN}${line}${ANSI_RESET}`;
      }
      return line;
    });

    return [headerLine, sepLine, ...bodyLines].join('\n');
  }

  private async fetchOne(
    node: NodeEndpoint,
    fetchFn: StatusFetchFn,
    timeoutMs: number,
  ): Promise<NodeStatusRow> {
    const url = `${node.baseUrl.replace(/\/+$/, '')}/status`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = async (): Promise<NodeStatusRow> => {
        const res = await fetchFn(url);
        if (!res.ok || res.status < 200 || res.status >= 300) {
          return {
            nodeId: node.nodeId,
            status: null,
            error: `HTTP ${res.status}`,
          };
        }
        const payload = await res.json();
        if (!isValidNodeStatus(payload)) {
          return {
            nodeId: node.nodeId,
            status: null,
            error: 'Invalid status payload',
          };
        }
        if (payload.nodeId !== node.nodeId) {
          return {
            nodeId: node.nodeId,
            status: null,
            error: `Node ID mismatch: expected ${node.nodeId}, got ${payload.nodeId}`,
          };
        }
        return {
          nodeId: node.nodeId,
          status: payload,
        };
      };

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout after ${timeoutMs}ms`));
        }, timeoutMs);
      });

      return await Promise.race([work(), timeoutPromise]);
    } catch (err) {
      return {
        nodeId: node.nodeId,
        status: null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private toCells(row: NodeStatusRow): string[] {
    if (row.status === null) {
      return [String(row.nodeId), 'down', '-', '-', '-', '-', '-'];
    }
    const s = row.status;
    const hashPrefix = s.stateHash ? s.stateHash.slice(0, 8) : '-';
    const leader = s.leaderId === null ? '-' : String(s.leaderId);
    return [
      String(row.nodeId),
      s.role,
      String(s.term),
      leader,
      String(s.commitOffset),
      String(s.lastApplied),
      hashPrefix,
    ];
  }

  private formatRow(cells: string[], widths: number[]): string {
    return cells.map((cell, idx) => cell.padEnd(widths[idx])).join(COL_GAP);
  }
}
