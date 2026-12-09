/** Talks to the cluster: HTTP admin of each node (through the Vite proxy) and the demo simulation control API. */

export const NODE_IDS = [1, 2, 3, 4, 5];

/** Socket.IO namespace of a node; the browser connects directly (the gateway allows any origin). */
export function wsUrl(nodeId: number): string {
  const host = import.meta.env.VITE_WOLFNET_HOST ?? window.location.hostname;
  return `http://${host}:${3000 + nodeId}/game`;
}

export const ENTRY_TYPES = [
  'NoOp', 'PlayerJoined', 'GameStarted', 'PhaseStarted', 'NightAction', 'CastVote',
  'PhaseClosed', 'NightResolved', 'VoteTallied', 'GameEnded',
] as const;

export interface NodeStatus {
  nodeId: number;
  role: 'BACKUP' | 'CANDIDATE' | 'GM';
  term: number;
  leaderId: number | null;
  ready: boolean;
  lastOffset: number;
  commitOffset: number;
  lastApplied: number;
  stateHash: string;
  lamport: number;
  peers: { nodeId: number; status: 'alive' | 'suspected'; lastHeardMs: number }[];
}

export interface FaultRules {
  dropPct: number;
  delayMs: number;
  reachable: number[] | null;
  pausedUntil: number;
}

export interface AdminLogLine {
  nodeId: number;
  lamport: number;
  offset: number;
  term: number;
  type: string;
  requestId?: string;
  clientId?: string;
  payload?: unknown;
}

async function http<T>(url: string, init?: RequestInit, timeoutMs = 1500): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, headers: { 'Content-Type': 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body as { message?: string }).message ?? `HTTP ${res.status}`);
    return body as T;
  } finally {
    clearTimeout(t);
  }
}

export const admin = {
  status: (id: number) => http<NodeStatus>(`/admin/${id}/status`, undefined, 1000),
  log: (id: number, from = 0) => http<{ entries: AdminLogLine[] }>(`/admin/${id}/log?from=${from}`),
  fault: (id: number, path: string, body: unknown = {}) =>
    http<{ ok: true } & Partial<FaultRules>>(`/admin/${id}/fault/${path}`, { method: 'POST', body: JSON.stringify(body) }),
};

/** Demo simulation control (npm run demo:sim). Absent on the real cluster: calls fail and the UI hides restart. */
export const sim = {
  nodes: () => http<{ id: number; alive: boolean }[]>('/sim/nodes', undefined, 800),
  restart: (id: number) => http<unknown>(`/sim/restart/${id}`, { method: 'POST' }, 10000),
};
