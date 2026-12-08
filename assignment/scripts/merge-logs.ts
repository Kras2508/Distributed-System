import {
  LogMerger,
  type LogFetchFn,
} from '../src/admin/log-merger';
import {
  DEFAULT_CONFIG_PATH,
  loadNodeEndpoints,
  readCliFlagValue,
  writeCliOutput,
} from './admin/status';

export interface MergeLogsOptions {
  configPath?: string;
  /** Use config/cluster.json (Docker-network hostnames) instead of the default config/cluster.local.json. */
  docker?: boolean;
  fromOffset?: number;
  fetchFn?: LogFetchFn;
  write?: (s: string) => void;
}

export interface ParsedMergeLogsArgs {
  configPath?: string;
  docker: boolean;
  fromOffset: number;
  help: boolean;
}

const defaultFetch: LogFetchFn = (url: string) => fetch(url);

/**
 * Fetch `/log` from all configured nodes, merge by Lamport timeline, format, and write output.
 */
export async function runMergeLogs(opts?: MergeLogsOptions): Promise<string> {
  const fromOffset = opts?.fromOffset ?? 0;
  if (!Number.isInteger(fromOffset) || fromOffset < 0) {
    throw new RangeError(`Invalid fromOffset: ${fromOffset}`);
  }

  const endpoints = loadNodeEndpoints(opts?.configPath, opts?.docker);
  const merger = new LogMerger();
  const timeline = await merger.fetchAndMerge(
    endpoints,
    opts?.fetchFn ?? defaultFetch,
    fromOffset,
  );
  const output = merger.format(timeline);
  (opts?.write ?? writeCliOutput)(output);
  return output;
}

/** Parses `[--from n] [--config p] [--docker] [--help]`; `--from` must be an integer >= 0. */
export function parseMergeLogsArgs(argv: string[]): ParsedMergeLogsArgs {
  let configPath: string | undefined;
  let docker = false;
  let fromOffset = 0;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--docker') {
      docker = true;
    } else if (arg === '--config' || arg.startsWith('--config=')) {
      const parsed = readCliFlagValue(argv, i, '--config');
      configPath = parsed.value;
      i = parsed.nextIndex;
    } else if (arg === '--from' || arg.startsWith('--from=')) {
      const parsed = readCliFlagValue(argv, i, '--from');
      const offset = Number(parsed.value);
      if (parsed.value.trim() === '' || !Number.isInteger(offset) || offset < 0) {
        throw new Error(`Invalid --from value: ${parsed.value}`);
      }
      fromOffset = offset;
      i = parsed.nextIndex;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { configPath, docker, fromOffset, help };
}

function printUsage(): void {
  process.stdout.write(
    'Usage: ts-node scripts/merge-logs.ts [--from <n>] [--config <path>] [--docker]\n' +
      `  default config: ${DEFAULT_CONFIG_PATH}; --docker uses config/cluster.json (inside the Docker network)\n`,
  );
}

async function main(): Promise<void> {
  const args = parseMergeLogsArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }

  await runMergeLogs({
    configPath: args.configPath,
    docker: args.docker,
    fromOffset: args.fromOffset,
  });
}

if (require.main === module) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
