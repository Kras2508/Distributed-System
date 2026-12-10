/**
 * Admin CLI dispatcher (KR-08b). Owner: Kras.
 *   npm run admin -- status|watch [...]        → scripts/admin/status.ts (Qbao, QB-10c)
 *   npm run admin -- <fault command> [...]     → scripts/admin/faults.ts
 * Nodes come from --config <path> (default config/cluster.local.json: Docker publishes the admin ports on localhost).
 */
import { readFileSync } from 'node:fs';
import { FAULT_COMMANDS, runFault, type AdminEndpoint, type FetchFn } from './faults';

/** Exports of scripts/admin/status.ts (QB-10c) used here. */
interface StatusModule {
  runStatus(opts: { configPath?: string; color?: boolean }): Promise<string>;
  runWatch(opts: { configPath?: string; intervalMs?: number; color?: boolean }): Promise<void>;
}

const USAGE = `usage: npm run admin -- <command> [--config path]
  status | watch [--interval ms]     cluster table (scripts/admin/status.ts)
  kill <id|gm>                       exit the node after 50 ms
  kill-after <id|gm> <EntryType>     exit right after the GM appends that entry type
  pause <id|all|gm> <seconds>        stop node-to-node traffic
  drop <id|all|gm> <pct>             drop pct% of messages
  delay <id|all|gm> <ms>             delay every message
  partition 1,2,3 4,5                symmetric partition (sent to every node)
  heal [id|all]                      clear every fault rule`;

export function loadEndpoints(configPath: string): AdminEndpoint[] {
  const raw = JSON.parse(readFileSync(configPath, 'utf8')) as { nodes: { id: number; host?: string; adminPort: number }[] };
  return raw.nodes.map((n) => ({ nodeId: n.id, baseUrl: `http://${process.env.WOLFNET_ADMIN_HOST ?? n.host ?? '127.0.0.1'}:${n.adminPort}` }));
}

/** Splits off --config; returns the remaining args. */
export function parseArgs(argv: string[]): { configPath: string; rest: string[] } {
  const rest: string[] = [];
  let configPath = 'config/cluster.local.json';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--config') configPath = argv[++i] ?? configPath;
    else if (argv[i].startsWith('--config=')) configPath = argv[i].slice('--config='.length);
    else rest.push(argv[i]);
  }
  return { configPath, rest };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd === 'status' || cmd === 'watch') {
    // status.ts is Qbao's (QB-10c). A computed path keeps this file compiling before QB-10c is merged.
    const statusPath = './status';
    const status = (await import(statusPath)) as StatusModule;
    const { configPath, rest } = parseArgs(argv.slice(1));
    const i = rest.indexOf('--interval');
    const intervalMs = i >= 0 ? Number(rest[i + 1]) : undefined;
    if (cmd === 'watch') await status.runWatch({ configPath, intervalMs, color: true });
    else await status.runStatus({ configPath, color: true });
    return;
  }
  if (!cmd || !(FAULT_COMMANDS as readonly string[]).includes(cmd)) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = cmd ? 1 : 0;
    return;
  }
  const { configPath, rest } = parseArgs(argv.slice(1));
  const lines = await runFault(cmd, rest, loadEndpoints(configPath), fetch as unknown as FetchFn);
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (require.main === module) {
  main().catch((err: Error) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
}
