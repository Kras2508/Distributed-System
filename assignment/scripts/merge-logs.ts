import {
  LogMerger,
  type LogFetchFn,
} from '../src/admin/log-merger';
import {
  loadNodeEndpoints,
  readCliFlagValue,
  writeCliOutput,
} from './admin/status';

export interface MergeLogsOptions {
  configPath?: string;
  local?: boolean;
  fromOffset?: number;
  fetchFn?: LogFetchFn;
  write?: (s: string) => void;
}

interface ParsedMergeLogsArgs {
  configPath?: string;
  local: boolean;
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

  const endpoints = loadNodeEndpoints(opts?.configPath, opts?.local);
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

function parseMergeLogsArgs(argv: string[]): ParsedMergeLogsArgs {
  let configPath: string | undefined;
  let local = false;
  let fromOffset = 0;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--local') {
      local = true;
    } else if (arg === '--config' || arg.startsWith('--config=')) {
      const parsed = readCliFlagValue(argv, i, '--config');
      configPath = parsed.value;
      i = parsed.nextIndex;
    } else if (arg === '--from' || arg.startsWith('--from=')) {
      const parsed = readCliFlagValue(argv, i, '--from');
      const offset = Number(parsed.value);
      if (!Number.isInteger(offset) || offset < 0) {
        throw new Error(`Invalid --from value: ${parsed.value}`);
      }
      fromOffset = offset;
      i = parsed.nextIndex;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { configPath, local, fromOffset, help };
}

function printUsage(): void {
  process.stdout.write(
    'Usage: ts-node scripts/merge-logs.ts [--from <n>] [--config <path>] [--local]\n',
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
    local: args.local,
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
