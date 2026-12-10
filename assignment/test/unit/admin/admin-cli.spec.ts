import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findGm, partition, planFault, resolve, runFault, type AdminEndpoint, type FetchFn } from '../../../scripts/admin/faults';
import { loadEndpoints, parseArgs } from '../../../scripts/admin/index';

const EPS: AdminEndpoint[] = [1, 2, 3, 4, 5].map((n) => ({ nodeId: n, baseUrl: `http://h:${5000 + n}` }));
const IDS = EPS.map((e) => e.nodeId);

function fakeFetch(gm: number | null, down: number[] = []) {
  const posts: [string, unknown][] = [];
  const fn: FetchFn = async (url, init) => {
    const port = Number(new URL(url).port);
    if (down.includes(port - 5000)) throw new Error('ECONNREFUSED');
    if (!init) return { ok: true, status: 200, json: async () => ({ role: port - 5000 === gm ? 'GM' : 'BACKUP', term: 4 }) };
    posts.push([url, JSON.parse(init.body!)]);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  return { fn, posts };
}

describe('UT-M9-01 admin CLI fault commands', () => {
  it('UT-M9-01 partition 1,2,3 4,5 sends each node its own group (symmetric); unlisted nodes are isolated', () => {
    expect(partition(['1,2,3', '4,5'], IDS).map((r) => [r.nodeId, r.body.reachable])).toEqual([
      [1, [1, 2, 3]], [2, [1, 2, 3]], [3, [1, 2, 3]], [4, [4, 5]], [5, [4, 5]],
    ]);
    expect(partition(['1,2', '3'], IDS).find((r) => r.nodeId === 5)!.body.reachable).toEqual([5]);
    expect(() => partition(['1,2,3'], IDS)).toThrow('at least two groups');
    expect(() => partition(['1,2', '2,3'], IDS)).toThrow('node 2 is in two groups');
    expect(() => partition(['1,9', '2'], IDS)).toThrow('node 9 is not in the cluster config');
  });

  it('UT-M9-01 commands map to docs/08 §8.3 paths and bodies; bad arguments are rejected before sending', () => {
    expect(planFault('drop', ['all', '30'], IDS)).toEqual({ target: 'all', path: '/fault/drop', body: { pct: 30 } });
    expect(planFault('delay', ['2', '150'], IDS)).toEqual({ target: 2, path: '/fault/delay', body: { ms: 150 } });
    expect(planFault('pause', ['gm', '5'], IDS)).toEqual({ target: 'gm', path: '/fault/pause', body: { seconds: 5 } });
    expect(planFault('kill-after', ['gm', 'NightResolved'], IDS).body).toEqual({ entryType: 'NightResolved' });
    expect(planFault('heal', [], IDS).target).toBe('all');
    expect(planFault('kill', ['3'], IDS)).toEqual({ target: 3, path: '/fault/kill', body: {} });
    expect(() => planFault('kill', ['all'], IDS)).toThrow('bad node');
    expect(() => planFault('drop', ['1'], IDS)).toThrow('missing or bad pct');
    expect(() => planFault('kill-after', ['gm'], IDS)).toThrow('usage');
    expect(() => planFault('explode', [], IDS)).toThrow('unknown fault command');
  });

  it('UT-M9-01 kill gm asks every /status and kills only the GM; down nodes are skipped', async () => {
    const { fn, posts } = fakeFetch(4, [2]);
    expect(await findGm(EPS, fn)).toBe(4);
    const lines = await runFault('kill', ['gm'], EPS, fn);
    expect(posts).toEqual([['http://h:5004/fault/kill', {}]]);
    expect(lines).toEqual(['node 4: 200 {"ok":true}']);
    await expect(findGm(EPS, fakeFetch(null).fn)).rejects.toThrow('no node reports role GM');
  });

  it('UT-M9-01 drop all posts to every node and reports a node that is down', async () => {
    const { fn, posts } = fakeFetch(1, [3]);
    const lines = await runFault('drop', ['all', '20'], EPS, fn);
    expect(posts.map(([u]) => u)).toEqual([1, 2, 4, 5].map((n) => `http://h:${5000 + n}/fault/drop`));
    expect(lines[2]).toBe('node 3: error ECONNREFUSED');
    expect(await resolve({ requests: [] }, EPS, fn)).toEqual([]);
  });

  it('UT-M9-01 config parsing: --config flag and endpoints from adminPort', () => {
    expect(parseArgs(['drop', '--config', 'x.json', 'all'])).toEqual({ configPath: 'x.json', rest: ['drop', 'all'] });
    expect(parseArgs(['--config=y.json']).configPath).toBe('y.json');
    expect(parseArgs([]).configPath).toBe('config/cluster.local.json');
    const dir = mkdtempSync(join(tmpdir(), 'wolf-'));
    const f = join(dir, 'c.json');
    writeFileSync(f, JSON.stringify({ nodes: [{ id: 1, host: 'a', adminPort: 5001 }, { id: 2, adminPort: 5002 }] }));
    expect(loadEndpoints(f)).toEqual([{ nodeId: 1, baseUrl: 'http://a:5001' }, { nodeId: 2, baseUrl: 'http://127.0.0.1:5002' }]);
  });
});
