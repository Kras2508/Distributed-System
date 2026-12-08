import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseMergeLogsArgs, runMergeLogs } from '../../../scripts/merge-logs';
import type { LogFetchFn } from '../../../src/admin/log-merger';

describe('UT-M9-02 merge-logs CLI', () => {
  let dir: string;
  let configPath: string;
  const savedHost = process.env.WOLFNET_ADMIN_HOST;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wolfnet-merge-logs-cli-'));
    configPath = path.join(dir, 'cluster.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({ nodes: [{ id: 1, host: 'n1', adminPort: 5001 }, { id: 2, host: 'n2', adminPort: 5002 }] }),
    );
    delete process.env.WOLFNET_ADMIN_HOST;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (savedHost === undefined) delete process.env.WOLFNET_ADMIN_HOST;
    else process.env.WOLFNET_ADMIN_HOST = savedHost;
  });

  it('UT-M9-02 parses --from/--config/--docker and rejects empty, negative, fractional or unknown values', () => {
    expect(parseMergeLogsArgs([])).toEqual({ configPath: undefined, docker: false, fromOffset: 0, help: false });
    expect(parseMergeLogsArgs(['--from', '0'])).toMatchObject({ fromOffset: 0 });
    expect(parseMergeLogsArgs(['--from=12', '--config', 'c.json', '--docker', '-h'])).toEqual({
      configPath: 'c.json',
      docker: true,
      fromOffset: 12,
      help: true,
    });

    expect(() => parseMergeLogsArgs(['--from', ''])).toThrow('Missing value for --from');
    expect(() => parseMergeLogsArgs(['--from=   '])).toThrow('Invalid --from value');
    expect(() => parseMergeLogsArgs(['--from', '-1'])).toThrow('Invalid --from value: -1');
    expect(() => parseMergeLogsArgs(['--from=-1'])).toThrow('Invalid --from value: -1');
    expect(() => parseMergeLogsArgs(['--from', '1.5'])).toThrow('Invalid --from value: 1.5');
    expect(() => parseMergeLogsArgs(['--from', 'abc'])).toThrow('Invalid --from value: abc');
    expect(() => parseMergeLogsArgs(['--local'])).toThrow('Unknown argument: --local');
  });

  it('UT-M9-02 runMergeLogs fetches /log?from=n from every node and writes the Lamport-ordered timeline', async () => {
    const urls: string[] = [];
    const fetchFn: LogFetchFn = async (url) => {
      urls.push(url);
      if (url.startsWith('http://n2')) return { ok: false, status: 503, json: async () => null };
      return {
        ok: true,
        status: 200,
        json: async () => [
          { lamport: 7, offset: 4, term: 2, type: 'CastVote' },
          { lamport: 3, offset: 3, term: 2, type: 'NoOp' },
        ],
      };
    };
    const written: string[] = [];

    const output = await runMergeLogs({ configPath, fromOffset: 3, fetchFn, write: (s) => written.push(s) });

    expect(urls.sort()).toEqual(['http://n1:5001/log?from=3', 'http://n2:5002/log?from=3']);
    expect(written).toEqual([output]);
    const lines = output.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('NoOp');
    expect(lines[1]).toContain('CastVote');
    expect(lines[2]).toBe('node-2 down (HTTP 503)');

    await expect(runMergeLogs({ configPath, fromOffset: -1, fetchFn })).rejects.toThrow('Invalid fromOffset: -1');
    await expect(runMergeLogs({ configPath, fromOffset: 0.5, fetchFn })).rejects.toThrow('Invalid fromOffset: 0.5');
  });
});
