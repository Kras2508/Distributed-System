/**
 * Fault commands of the admin CLI (KR-08b, docs/08 §8.3). Owner: Kras.
 *   kill <id|gm>                 POST /fault/kill on one node (gm = the node whose /status says role GM)
 *   kill-after <id|gm> <Type>    POST /fault/kill-after {entryType}
 *   pause <id|all> <seconds>     POST /fault/pause {seconds}
 *   drop <id|all> <pct>          POST /fault/drop {pct}
 *   delay <id|all> <ms>          POST /fault/delay {ms}
 *   partition 1,2,3 4,5          POST /fault/partition {reachable} to EVERY node with its own group (symmetric);
 *                                nodes in no group are isolated
 *   heal [id|all]                POST /fault/heal
 */
export interface AdminEndpoint {
  nodeId: number;
  baseUrl: string;
}

export interface AdminRequest {
  nodeId: number;
  path: string;
  body: Record<string, unknown>;
}

/** Node selector: a node id, every node, or whichever node is GM right now (resolved by the caller). */
export type Target = number | 'all' | 'gm';

export interface FaultPlan {
  target?: Target;
  /** Already expanded per node (partition). */
  requests?: AdminRequest[];
  path?: string;
  body?: Record<string, unknown>;
}

export type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export const FAULT_COMMANDS = ['kill', 'kill-after', 'pause', 'drop', 'delay', 'partition', 'heal'] as const;

function target(arg: string | undefined, allowAll: boolean, allowGm: boolean): Target {
  if (arg === 'all' && allowAll) return 'all';
  if (arg === 'gm' && allowGm) return 'gm';
  const n = Number(arg);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`bad node "${arg ?? ''}" (expected an id${allowAll ? ', all' : ''}${allowGm ? ', gm' : ''})`);
  return n;
}

function num(arg: string | undefined, what: string): number {
  const n = Number(arg);
  if (arg === undefined || !Number.isFinite(n)) throw new Error(`missing or bad ${what}`);
  return n;
}

/** Parses argv (after the command word) into what to send; pure, so it is unit-tested. */
export function planFault(cmd: string, args: string[], nodeIds: number[]): FaultPlan {
  switch (cmd) {
    case 'kill':
      return { target: target(args[0], false, true), path: '/fault/kill', body: {} };
    case 'kill-after':
      if (!args[1]) throw new Error('usage: kill-after <id|gm> <EntryType>');
      return { target: target(args[0], false, true), path: '/fault/kill-after', body: { entryType: args[1] } };
    case 'pause':
      return { target: target(args[0], true, true), path: '/fault/pause', body: { seconds: num(args[1], 'seconds') } };
    case 'drop':
      return { target: target(args[0], true, true), path: '/fault/drop', body: { pct: num(args[1], 'pct') } };
    case 'delay':
      return { target: target(args[0], true, true), path: '/fault/delay', body: { ms: num(args[1], 'ms') } };
    case 'heal':
      return { target: args[0] === undefined ? 'all' : target(args[0], true, true), path: '/fault/heal', body: {} };
    case 'partition':
      return { requests: partition(args, nodeIds) };
    default:
      throw new Error(`unknown fault command ${cmd}`);
  }
}

export function partition(groups: string[], nodeIds: number[]): AdminRequest[] {
  if (groups.length < 2) throw new Error('usage: partition 1,2,3 4,5 (at least two groups)');
  const groupOf = new Map<number, number[]>();
  for (const g of groups) {
    const ids = g.split(',').map((x) => target(x, false, false) as number);
    for (const id of ids) {
      if (!nodeIds.includes(id)) throw new Error(`node ${id} is not in the cluster config`);
      if (groupOf.has(id)) throw new Error(`node ${id} is in two groups`);
      groupOf.set(id, ids);
    }
  }
  return nodeIds.map((id) => ({ nodeId: id, path: '/fault/partition', body: { reachable: groupOf.get(id) ?? [id] } }));
}

/** Finds the GM by asking every node's /status; the one with role GM and the highest term wins. */
export async function findGm(endpoints: AdminEndpoint[], fetchFn: FetchFn): Promise<number> {
  const found: { nodeId: number; term: number }[] = [];
  await Promise.all(
    endpoints.map(async (e) => {
      try {
        const res = await fetchFn(`${e.baseUrl}/status`);
        const s = (await res.json()) as { role?: string; term?: number };
        if (res.ok && s.role === 'GM') found.push({ nodeId: e.nodeId, term: s.term ?? 0 });
      } catch {
        /* node down: not the GM */
      }
    }),
  );
  if (found.length === 0) throw new Error('no node reports role GM');
  return found.sort((a, b) => b.term - a.term)[0].nodeId;
}

export async function resolve(plan: FaultPlan, endpoints: AdminEndpoint[], fetchFn: FetchFn): Promise<AdminRequest[]> {
  if (plan.requests) return plan.requests;
  const t = plan.target!;
  const ids = t === 'all' ? endpoints.map((e) => e.nodeId) : [t === 'gm' ? await findGm(endpoints, fetchFn) : t];
  return ids.map((nodeId) => ({ nodeId, path: plan.path!, body: plan.body! }));
}

/** Sends each request; returns one line per node ("node 2: 200 {...}" or "node 2: error ..."). */
export async function send(requests: AdminRequest[], endpoints: AdminEndpoint[], fetchFn: FetchFn): Promise<string[]> {
  return Promise.all(
    requests.map(async (r) => {
      const ep = endpoints.find((e) => e.nodeId === r.nodeId);
      if (!ep) return `node ${r.nodeId}: not in config`;
      try {
        const res = await fetchFn(`${ep.baseUrl}${r.path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(r.body),
        });
        return `node ${r.nodeId}: ${res.status} ${JSON.stringify(await res.json().catch(() => null))}`;
      } catch (err) {
        return `node ${r.nodeId}: error ${(err as Error).message}`;
      }
    }),
  );
}

export async function runFault(cmd: string, args: string[], endpoints: AdminEndpoint[], fetchFn: FetchFn): Promise<string[]> {
  const plan = planFault(cmd, args, endpoints.map((e) => e.nodeId));
  return send(await resolve(plan, endpoints, fetchFn), endpoints, fetchFn);
}
