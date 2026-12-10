import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_CONFIG_PATH,
  loadNodeEndpoints,
  parseStatusCliArgs,
  readCliFlagValue,
  runStatus,
  runWatch,
} from '../../../scripts/admin/status';
import type { StatusFetchFn } from '../../../src/admin/status-table';
import type { NodeStatus } from '../../../src/shared/types/status';

function makeStatus(nodeId: number, role: NodeStatus['role']): NodeStatus {
  return {
    nodeId,
    role,
    term: 2,
    leaderId: 1,
    ready: true,
    lastOffset: 5,
    commitOffset: 5,
    lastApplied: 5,
    stateHash: 'abcdef1234567890',
    lamport: 9,
    peers: [],
  };
}

describe('UT-M9-02 admin status CLI', () => {
  let dir: string;
  let configPath: string;
  const savedHost = process.env.WOLFNET_ADMIN_HOST;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wolfnet-status-cli-'));
    configPath = path.join(dir, 'cluster.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({ nodes: [{ id: 1, host: 'n1', adminPort: 5001 }, { id: 2, adminPort: 5002 }] }),
    );
    delete process.env.WOLFNET_ADMIN_HOST;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (savedHost === undefined) delete process.env.WOLFNET_ADMIN_HOST;
    else process.env.WOLFNET_ADMIN_HOST = savedHost;
  });

  it('UT-M9-02 parses status/watch flags and rejects unknown or incomplete arguments', () => {
    expect(parseStatusCliArgs([])).toEqual({
      command: 'status',
      configPath: undefined,
      docker: false,
      intervalMs: undefined,
      color: true,
      help: false,
    });
    expect(parseStatusCliArgs(['watch', '--config=c.json', '--interval', '250', '--no-color', '--docker'])).toEqual({
      command: 'watch',
      configPath: 'c.json',
      docker: true,
      intervalMs: 250,
      color: false,
      help: false,
    });
    expect(parseStatusCliArgs(['-h']).help).toBe(true);
    expect(() => parseStatusCliArgs(['--bogus'])).toThrow('Unknown option: --bogus');
    expect(() => parseStatusCliArgs(['status', 'extra'])).toThrow('Unexpected argument: extra');
    expect(() => parseStatusCliArgs(['--interval', '0'])).toThrow('Invalid --interval value: 0');
    expect(() => parseStatusCliArgs(['--config'])).toThrow('Missing value for --config');
    expect(() => parseStatusCliArgs(['--interval', ''])).toThrow('Missing value for --interval');
    expect(() => parseStatusCliArgs(['--interval', ' '])).toThrow('Invalid --interval value');
    expect(() => readCliFlagValue(['--config', ''], 0, '--config')).toThrow('Missing value for --config');
    expect(() => readCliFlagValue(['--config='], 0, '--config')).toThrow('Missing value for --config');
    expect(readCliFlagValue(['--config', 'x.json'], 0, '--config')).toEqual({ value: 'x.json', nextIndex: 1 });
  });

  it('UT-M9-02 loads admin endpoints with WOLFNET_ADMIN_HOST taking precedence like the fault CLI', () => {
    expect(loadNodeEndpoints(configPath)).toEqual([
      { nodeId: 1, baseUrl: 'http://n1:5001' },
      { nodeId: 2, baseUrl: 'http://127.0.0.1:5002' },
    ]);

    process.env.WOLFNET_ADMIN_HOST = 'localhost';
    expect(loadNodeEndpoints(configPath).map((e) => e.baseUrl)).toEqual([
      'http://localhost:5001',
      'http://localhost:5002',
    ]);

    // An empty WOLFNET_ADMIN_HOST is treated as unset rather than producing `http://:port`.
    process.env.WOLFNET_ADMIN_HOST = '';
    expect(loadNodeEndpoints(configPath)[0].baseUrl).toBe('http://n1:5001');

    fs.writeFileSync(configPath, JSON.stringify({ nodes: [{ id: 'x', adminPort: 1 }] }));
    expect(() => loadNodeEndpoints(configPath)).toThrow('Invalid node entry at index 0');
    fs.writeFileSync(configPath, JSON.stringify({ peers: [] }));
    expect(() => loadNodeEndpoints(configPath)).toThrow('missing "nodes" array');
  });

  it('UT-M9-02 defaults to the host config like `npm run admin`, and --docker picks the Docker-network one', () => {
    const assignmentRoot = path.resolve(__dirname, '../../..');
    const load = (file: string): { id: number; host?: string; adminPort: number }[] =>
      JSON.parse(fs.readFileSync(path.join(assignmentRoot, file), 'utf8')).nodes;
    const urls = (nodes: { host?: string; adminPort: number }[]): string[] =>
      nodes.map((n) => `http://${n.host ?? '127.0.0.1'}:${n.adminPort}`);

    expect(DEFAULT_CONFIG_PATH).toBe('config/cluster.local.json');
    expect(loadNodeEndpoints().map((e) => e.baseUrl)).toEqual(urls(load('config/cluster.local.json')));
    expect(loadNodeEndpoints(undefined, true).map((e) => e.baseUrl)).toEqual(urls(load('config/cluster.json')));
  });

  it('UT-M9-02 runStatus fetches every node once and writes the rendered table', async () => {
    const urls: string[] = [];
    const fetchFn: StatusFetchFn = async (url) => {
      urls.push(url);
      const id = url.includes(':5001') ? 1 : 2;
      return { ok: true, status: 200, json: async () => makeStatus(id, id === 1 ? 'GM' : 'BACKUP') };
    };
    const written: string[] = [];

    const output = await runStatus({ configPath, color: false, fetchFn, write: (s) => written.push(s) });

    expect(urls.sort()).toEqual(['http://127.0.0.1:5002/status', 'http://n1:5001/status']);
    expect(written).toEqual([output]);
    expect(output).toContain('GM');
    expect(output).toContain('BACKUP');
  });

  it('UT-M9-02 runWatch re-renders until aborted and removes its SIGINT listener', async () => {
    const sigintBefore = process.listenerCount('SIGINT');
    const controller = new AbortController();
    const frames: string[] = [];
    const fetchFn: StatusFetchFn = async () => ({ ok: true, status: 200, json: async () => makeStatus(1, 'GM') });

    await runWatch({
      configPath,
      color: false,
      intervalMs: 1,
      fetchFn,
      signal: controller.signal,
      write: (s) => {
        frames.push(s);
        if (frames.length === 3) controller.abort();
      },
    });

    expect(frames).toHaveLength(3);
    expect(frames.every((f) => f.startsWith('\x1b[2J\x1b[H'))).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore);

    // Abort while a fetch is still pending: runWatch returns without waiting for it.
    const hanging = new AbortController();
    const pending = runWatch({
      configPath,
      intervalMs: 1,
      fetchFn: () => new Promise(() => undefined),
      signal: hanging.signal,
      write: () => undefined,
    });
    hanging.abort();
    await expect(pending).resolves.toBeUndefined();
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore);

    // SIGINT (Ctrl+C) stops the loop too: invoke the listener runWatch registered, not process.emit,
    // so no other SIGINT handler in the test process is triggered.
    const before = new Set(process.listeners('SIGINT'));
    const sigintFrames: string[] = [];
    const watching = runWatch({ configPath, intervalMs: 1, fetchFn, write: (s) => sigintFrames.push(s) });
    const added = process.listeners('SIGINT').filter((l) => !before.has(l));
    expect(added).toHaveLength(1);
    while (sigintFrames.length === 0) await new Promise((r) => setTimeout(r, 1));
    (added[0] as () => void)();
    await expect(watching).resolves.toBeUndefined();
    const framesAtStop = sigintFrames.length;
    await new Promise((r) => setTimeout(r, 20));
    expect(sigintFrames).toHaveLength(framesAtStop);
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore);

    await expect(runWatch({ configPath, intervalMs: 0 })).rejects.toThrow('Invalid intervalMs: 0');
  });
});
