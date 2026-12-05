import type { NodeId } from '../shared/types/envelope';

/** Single log entry normalized with its originating node id and Lamport timestamp. */
export interface NodeLogItem {
  nodeId: NodeId;
  lamport: number;
  offset: number;
  term: number;
  type: string;
  requestId?: string;
  clientId?: string;
  payload?: unknown;
}

/** Target node endpoint configuration for fetching `/log`. */
export type NodeLogSource =
  | { nodeId: NodeId; baseUrl: string }
  | { nodeId: NodeId; url: string };

/** Result of fetching logs from one node. */
export type NodeLogFetchResult =
  | { nodeId: NodeId; ok: true; entries: NodeLogItem[]; skippedCount?: number }
  | { nodeId: NodeId; ok: false; error: string };

/** Unreachable or failed node entry in a merged timeline. */
export interface DownNode {
  nodeId: NodeId;
  error: string;
}

/** Combined log timeline across healthy nodes, warnings, and failed nodes. */
export interface MergedTimeline {
  entries: NodeLogItem[];
  downNodes: DownNode[];
  warnings: Array<{ nodeId: NodeId; skippedCount: number }>;
}

/** Minimal HTTP fetch abstraction injected into `LogMerger.fetchAndMerge`. */
export type LogFetchFn = (
  url: string,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function resolveBaseUrl(source: NodeLogSource): string {
  const raw = 'baseUrl' in source ? source.baseUrl : source.url;
  return raw.replace(/\/+$/, '');
}

function extractRawEntries(data: unknown): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (typeof data === 'object' && data !== null && 'entries' in data) {
    const maybeEntries = (data as { entries: unknown }).entries;
    if (Array.isArray(maybeEntries)) return maybeEntries;
  }
  return null;
}

function parseLogItem(raw: unknown, fallbackNodeId: NodeId): NodeLogItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.lamport !== 'number' || !Number.isFinite(r.lamport) ||
    typeof r.offset !== 'number' || !Number.isFinite(r.offset) ||
    typeof r.term !== 'number' || !Number.isFinite(r.term) ||
    typeof r.type !== 'string' || r.type.length === 0
  ) {
    return null;
  }
  if (r.nodeId !== undefined && (typeof r.nodeId !== 'number' || !Number.isFinite(r.nodeId))) {
    return null;
  }
  const item: NodeLogItem = {
    nodeId: r.nodeId ?? fallbackNodeId,
    lamport: r.lamport,
    offset: r.offset,
    term: r.term,
    type: r.type,
  };
  if (typeof r.requestId === 'string') item.requestId = r.requestId;
  if (typeof r.clientId === 'string') item.clientId = r.clientId;
  if ('payload' in r && r.payload !== undefined) item.payload = r.payload;
  return item;
}

function normalizeEntry(entry: NodeLogItem, fallbackNodeId: NodeId): NodeLogItem {
  return {
    ...entry,
    nodeId: typeof entry.nodeId === 'number' && Number.isFinite(entry.nodeId)
      ? entry.nodeId
      : fallbackNodeId,
  };
}

async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function formatEntryLine(entry: NodeLogItem): string {
  const parts = [
    `[L${entry.lamport}]`,
    `node-${entry.nodeId}`,
    `offset=${entry.offset}`,
    `term=${entry.term}`,
    entry.type,
  ];
  if (entry.requestId !== undefined) parts.push(`req=${entry.requestId}`);
  if (entry.clientId !== undefined) parts.push(`client=${entry.clientId}`);
  return parts.join(' ');
}

/**
 * Fetches, merges, and formats `/log` timelines across cluster nodes ordered by
 * `(lamport ASC, nodeId ASC, offset ASC)` while isolating down/failing nodes.
 */
export class LogMerger {
  /** Merge per-node fetch results into a deterministically ordered timeline. */
  merge(results: NodeLogFetchResult[]): MergedTimeline {
    const entries: NodeLogItem[] = [];
    const downNodes: DownNode[] = [];
    const warnings: Array<{ nodeId: NodeId; skippedCount: number }> = [];

    for (const result of results) {
      if (result.ok) {
        for (const entry of result.entries) {
          entries.push(normalizeEntry(entry, result.nodeId));
        }
        if (result.skippedCount && result.skippedCount > 0) {
          warnings.push({ nodeId: result.nodeId, skippedCount: result.skippedCount });
        }
      } else {
        downNodes.push({ nodeId: result.nodeId, error: result.error });
      }
    }

    entries.sort((a, b) => a.lamport - b.lamport || a.nodeId - b.nodeId || a.offset - b.offset);
    downNodes.sort((a, b) => a.nodeId - b.nodeId);
    warnings.sort((a, b) => a.nodeId - b.nodeId);

    return { entries, downNodes, warnings };
  }

  /** Format a merged timeline into human-readable lines, including down nodes and warnings. */
  format(timeline: MergedTimeline): string {
    const lines = timeline.entries.map(formatEntryLine);
    for (const down of timeline.downNodes) {
      lines.push(`node-${down.nodeId} down (${down.error})`);
    }
    for (const warning of timeline.warnings ?? []) {
      lines.push(`node-${warning.nodeId} warning (skipped ${warning.skippedCount} invalid log entry(ies))`);
    }
    return lines.join('\n');
  }

  /** Fetch `/log?from=<fromOffset>` concurrently from all nodes and merge results. */
  async fetchAndMerge(
    nodes: NodeLogSource[],
    fetchFn: LogFetchFn,
    fromOffset = 0,
    timeoutMs = 2000,
  ): Promise<MergedTimeline> {
    const results = await Promise.all(
      nodes.map((node) => this.fetchNode(node, fetchFn, fromOffset, timeoutMs)),
    );
    return this.merge(results);
  }

  private async fetchNode(
    node: NodeLogSource,
    fetchFn: LogFetchFn,
    fromOffset: number,
    timeoutMs: number,
  ): Promise<NodeLogFetchResult> {
    const url = `${resolveBaseUrl(node)}/log?from=${fromOffset}`;
    const fetchAndParse = async (): Promise<NodeLogFetchResult> => {
      const response = await fetchFn(url);
      if (!response || typeof response.ok !== 'boolean' || typeof response.json !== 'function') {
        return { nodeId: node.nodeId, ok: false, error: 'Invalid fetch response' };
      }
      if (!response.ok) {
        return { nodeId: node.nodeId, ok: false, error: `HTTP ${response.status}` };
      }
      const data = await response.json();
      const rawEntries = extractRawEntries(data);
      if (!rawEntries) {
        return { nodeId: node.nodeId, ok: false, error: 'Invalid log payload' };
      }
      const entries: NodeLogItem[] = [];
      let badCount = 0;
      for (const raw of rawEntries) {
        const parsed = parseLogItem(raw, node.nodeId);
        if (parsed) {
          entries.push(parsed);
        } else {
          badCount += 1;
        }
      }
      if (badCount === 0) {
        return { nodeId: node.nodeId, ok: true, entries };
      }
      if (entries.length === 0) {
        return { nodeId: node.nodeId, ok: false, error: 'Invalid log entry' };
      }
      return {
        nodeId: node.nodeId,
        ok: true,
        entries,
        skippedCount: badCount,
      };
    };

    try {
      return await raceWithTimeout(fetchAndParse(), timeoutMs);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return { nodeId: node.nodeId, ok: false, error };
    }
  }
}
