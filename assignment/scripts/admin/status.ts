import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  StatusTable,
  type NodeEndpoint,
  type NodeStatusRow,
  type StatusFetchFn,
} from '../../src/admin/status-table';

interface RawClusterNode {
  id: number;
  host?: string;
  adminPort: number;
}

interface RawClusterConfig {
  nodes: RawClusterNode[];
}

export interface StatusRunOptions {
  configPath?: string;
  /** Use config/cluster.json (Docker-network hostnames) instead of the default config/cluster.local.json. */
  docker?: boolean;
  color?: boolean;
  fetchFn?: StatusFetchFn;
  write?: (s: string) => void;
}

export interface WatchRunOptions extends StatusRunOptions {
  intervalMs?: number;
  signal?: AbortSignal;
}

export type StatusCommand = 'status' | 'watch';

export interface ParsedStatusCliArgs {
  command: StatusCommand;
  configPath?: string;
  docker: boolean;
  intervalMs?: number;
  color: boolean;
  help: boolean;
}

const ASSIGNMENT_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_INTERVAL_MS = 500;
const CLEAR_SCREEN = '\x1b[2J\x1b[H';

const defaultFetch: StatusFetchFn = (url: string) => fetch(url);

export function writeCliOutput(output: string): void {
  if (output.length > 0) {
    process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
  }
}

/** Same default as `npm run admin` (scripts/admin/index.ts): the host-published ports in cluster.local.json. */
export const DEFAULT_CONFIG_PATH = 'config/cluster.local.json';
const DOCKER_CONFIG_PATH = 'config/cluster.json';

function resolveConfigPath(configPath?: string, docker?: boolean): string {
  const target = configPath ?? (docker ? DOCKER_CONFIG_PATH : DEFAULT_CONFIG_PATH);
  if (path.isAbsolute(target)) {
    return target;
  }
  const fromCwd = path.resolve(process.cwd(), target);
  if (fs.existsSync(fromCwd)) {
    return fromCwd;
  }
  const fromAssignment = path.resolve(ASSIGNMENT_ROOT, target);
  if (fs.existsSync(fromAssignment)) {
    return fromAssignment;
  }
  return fromCwd;
}

/**
 * Load node admin endpoints from a cluster configuration JSON file.
 */
export function loadNodeEndpoints(configPath?: string, docker?: boolean): NodeEndpoint[] {
  const resolved = resolveConfigPath(configPath, docker);
  const rawText = fs.readFileSync(resolved, 'utf8');
  const parsed: unknown = JSON.parse(rawText);

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as RawClusterConfig).nodes)
  ) {
    throw new Error(`Invalid cluster config in ${resolved}: missing "nodes" array`);
  }

  return (parsed as RawClusterConfig).nodes.map((node, idx) => {
    if (
      typeof node !== 'object' ||
      node === null ||
      typeof node.id !== 'number' ||
      !Number.isFinite(node.id) ||
      typeof node.adminPort !== 'number' ||
      !Number.isFinite(node.adminPort)
    ) {
      throw new Error(`Invalid node entry at index ${idx} in ${resolved}`);
    }
    // WOLFNET_ADMIN_HOST overrides the config host, as in scripts/admin/index.ts. Unlike there, an
    // empty value counts as unset here, so `WOLFNET_ADMIN_HOST=` cannot produce `http://:port`.
    const configHost = typeof node.host === 'string' && node.host.length > 0 ? node.host : undefined;
    const host = process.env.WOLFNET_ADMIN_HOST || configHost || '127.0.0.1';
    return {
      nodeId: node.id,
      baseUrl: `http://${host}:${node.adminPort}`,
    };
  });
}

/**
 * Fetch `/status` once across all configured nodes, render the status table, and write it.
 */
export async function runStatus(opts?: StatusRunOptions): Promise<string> {
  const endpoints = loadNodeEndpoints(opts?.configPath, opts?.docker);
  const table = new StatusTable();
  const rows = await table.fetchStatuses(endpoints, opts?.fetchFn ?? defaultFetch);
  const output = table.render(rows, { color: opts?.color });
  (opts?.write ?? writeCliOutput)(output);
  return output;
}

/**
 * Continuously refresh and render the cluster status table until aborted or interrupted.
 */
export async function runWatch(opts?: WatchRunOptions): Promise<void> {
  const intervalMs = opts?.intervalMs ?? DEFAULT_INTERVAL_MS;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError(`Invalid intervalMs: ${intervalMs}`);
  }
  if (opts?.signal?.aborted) {
    return;
  }

  const endpoints = loadNodeEndpoints(opts?.configPath, opts?.docker);
  const fetchFn = opts?.fetchFn ?? defaultFetch;
  const write = opts?.write ?? writeCliOutput;
  const table = new StatusTable();

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Wakes whatever the loop is currently awaiting. Each iteration makes a fresh promise, so a long
  // `watch` never piles reactions onto one long-lived promise.
  let wake: () => void = () => undefined;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    opts?.signal?.removeEventListener('abort', stop);
    process.off('SIGINT', stop);
    wake();
  };

  opts?.signal?.addEventListener('abort', stop, { once: true });
  process.on('SIGINT', stop);

  try {
    while (!stopped) {
      const rows = await new Promise<NodeStatusRow[] | null>((resolve, reject) => {
        wake = () => resolve(null);
        table.fetchStatuses(endpoints, fetchFn).then(resolve, reject);
      });
      if (stopped || rows === null) break;

      const output = table.render(rows, { color: opts?.color });
      write(`${CLEAR_SCREEN}${output}`);
      if (stopped) break;

      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(() => {
          timer = undefined;
          resolve();
        }, intervalMs);
      });
    }
  } finally {
    stop();
  }
}

/** Read a `--flag value` or `--flag=value` CLI argument; an empty value is an error in both forms. */
export function readCliFlagValue(argv: string[], index: number, flag: string): { value: string; nextIndex: number } {
  const arg = argv[index];
  const eqPrefix = `${flag}=`;
  if (arg.startsWith(eqPrefix)) {
    const value = arg.slice(eqPrefix.length);
    if (!value) {
      throw new Error(`Missing value for ${flag}`);
    }
    return { value, nextIndex: index };
  }
  const value = argv[index + 1];
  if (value === undefined || value === '' || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value, nextIndex: index + 1 };
}

/** Parses `status|watch [--config p] [--docker] [--interval ms] [--no-color] [--help]`. */
export function parseStatusCliArgs(argv: string[]): ParsedStatusCliArgs {
  let command: StatusCommand | undefined;
  let configPath: string | undefined;
  let docker = false;
  let intervalMs: number | undefined;
  let color = true;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--docker') {
      docker = true;
    } else if (arg === '--no-color') {
      color = false;
    } else if (arg === '--config' || arg.startsWith('--config=')) {
      const parsed = readCliFlagValue(argv, i, '--config');
      configPath = parsed.value;
      i = parsed.nextIndex;
    } else if (arg === '--interval' || arg.startsWith('--interval=')) {
      const parsed = readCliFlagValue(argv, i, '--interval');
      const ms = Number(parsed.value);
      if (parsed.value.trim() === '' || !Number.isFinite(ms) || ms <= 0) {
        throw new Error(`Invalid --interval value: ${parsed.value}`);
      }
      intervalMs = ms;
      i = parsed.nextIndex;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if ((arg === 'status' || arg === 'watch') && command === undefined) {
      command = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  return {
    command: command ?? 'status',
    configPath,
    docker,
    intervalMs,
    color,
    help,
  };
}

function printUsage(): void {
  process.stdout.write(
    'Usage: ts-node scripts/admin/status.ts [status|watch] [--config <path>] [--docker] [--interval <ms>] [--no-color]\n' +
      `  default config: ${DEFAULT_CONFIG_PATH}; --docker uses ${DOCKER_CONFIG_PATH} (inside the Docker network)\n`,
  );
}

async function main(): Promise<void> {
  const args = parseStatusCliArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }

  if (args.command === 'watch') {
    await runWatch({
      configPath: args.configPath,
      docker: args.docker,
      intervalMs: args.intervalMs,
      color: args.color,
    });
  } else {
    await runStatus({
      configPath: args.configPath,
      docker: args.docker,
      color: args.color,
    });
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
