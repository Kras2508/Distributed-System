import {
  StatusTable,
  isValidNodeStatus,
  type NodeEndpoint,
  type NodeStatusRow,
  type StatusFetchFn,
} from '../../../src/admin/status-table';
import type { NodeStatus } from '../../../src/shared/types/status';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStatus(overrides: Partial<NodeStatus> & { nodeId: number }): NodeStatus {
  return {
    role: 'BACKUP',
    term: 3,
    leaderId: 1,
    ready: true,
    lastOffset: 12,
    commitOffset: 12,
    lastApplied: 12,
    stateHash: 'abcdef1234567890deadbeef',
    lamport: 20,
    peers: [],
    ...overrides,
  };
}

describe('UT-M9-02 StatusTable', () => {
  const table = new StatusTable();

  afterEach(() => {
    jest.useRealTimers();
  });

  it('UT-M9-02-01 renders 5 nodes sorted by nodeId with 8-char stateHash prefix and highlights GM with ANSI when color is enabled', () => {
    const rows: NodeStatusRow[] = [
      { nodeId: 5, status: makeStatus({ nodeId: 5, role: 'BACKUP', stateHash: '5555666677778888' }) },
      { nodeId: 2, status: makeStatus({ nodeId: 2, role: 'BACKUP', stateHash: '2222333344445555' }) },
      { nodeId: 1, status: makeStatus({ nodeId: 1, role: 'GM', leaderId: 1, stateHash: '1111222233334444' }) },
      { nodeId: 4, status: makeStatus({ nodeId: 4, role: 'CANDIDATE', leaderId: null, stateHash: '' }) },
      { nodeId: 3, status: makeStatus({ nodeId: 3, role: 'BACKUP', stateHash: '3333444455556666' }) },
    ];

    const colored = table.render(rows, { color: true });
    const lines = colored.split('\n');

    expect(lines).toHaveLength(7);
    expect(lines[0]).toMatch(/NODE\s+ROLE\s+TERM\s+LEADER\s+COMMIT\s+APPLIED\s+HASH/);

    // Verify input array was not mutated
    expect(rows.map((r) => r.nodeId)).toEqual([5, 2, 1, 4, 3]);

    // Verify nodeId ASC order and 8-char hash prefix
    const dataLines = lines.slice(2);
    expect(dataLines[0]).toContain('\x1b[32m');
    expect(dataLines[0]).toContain('\x1b[0m');
    expect(dataLines[0]).toContain('GM');
    expect(dataLines[0]).toContain('11112222');
    expect(dataLines[0]).not.toContain('1111222233334444');

    expect(dataLines[1]).toMatch(/^2\s+BACKUP/);
    expect(dataLines[1]).not.toContain('\x1b[');
    expect(dataLines[2]).toMatch(/^3\s+BACKUP/);
    expect(dataLines[3]).toMatch(/^4\s+CANDIDATE\s+3\s+-\s+12\s+12\s+-$/);
    expect(dataLines[4]).toMatch(/^5\s+BACKUP/);

    // Plain output when color: false
    const plain = table.render(rows, { color: false });
    expect(plain).not.toContain('\x1b[');
    const plainData = plain.split('\n').slice(2);
    expect(plainData[0]).toMatch(/^1\s+GM\s+3\s+1\s+12\s+12\s+11112222$/);

    // Default opts behaves like color: true
    expect(table.render(rows)).toBe(colored);
  });

  it('UT-M9-02-02 renders dead/down nodes cleanly without breaking column alignment', () => {
    const rows: NodeStatusRow[] = [
      { nodeId: 1, status: makeStatus({ nodeId: 1, role: 'GM', leaderId: 1 }) },
      { nodeId: 2, status: null, error: 'HTTP 500\nInternal' },
      { nodeId: 3, status: null },
    ];

    const output = table.render(rows, { color: false });
    const lines = output.split('\n');

    expect(lines).toHaveLength(5);
    expect(lines[3]).toMatch(/^2\s+down\s+-\s+-\s+-\s+-\s+-\s+\(HTTP 500 Internal\)$/);
    expect(lines[4]).toMatch(/^3\s+down\s+-\s+-\s+-\s+-\s+-$/);

    // Every row has matching prefix width up to the HASH column end
    const headerIdx = lines[0].indexOf('HASH');
    expect(lines[2].slice(headerIdx, headerIdx + 8)).toBe('abcdef12');
    expect(lines[3].slice(headerIdx, headerIdx + 1)).toBe('-');
    expect(lines[4].slice(headerIdx, headerIdx + 1)).toBe('-');
  });

  it('UT-M9-02-03 fetchStatuses starts all 5 /status calls concurrently before any resolves and handles 2xx, non-2xx, and rejections', async () => {
    const endpoints: NodeEndpoint[] = [
      { nodeId: 1, baseUrl: 'http://node1:4001/' },
      { nodeId: 2, baseUrl: 'http://node2:4002' },
      { nodeId: 3, baseUrl: 'http://node3:4003' },
      { nodeId: 4, baseUrl: 'http://node4:4004' },
      { nodeId: 5, baseUrl: 'http://node5:4005' },
    ];

    const calledUrls: string[] = [];
    let inFlight = 0;
    const deferredByUrl = new Map<string, Deferred<Awaited<ReturnType<StatusFetchFn>>>>();
    const s1 = makeStatus({ nodeId: 1, role: 'GM', leaderId: 1 });

    const fetchFn: StatusFetchFn = (url) => {
      calledUrls.push(url);
      inFlight += 1;
      const deferred = createDeferred<Awaited<ReturnType<StatusFetchFn>>>();
      deferredByUrl.set(url, deferred);
      return deferred.promise.finally(() => {
        inFlight -= 1;
      });
    };

    const resultPromise = table.fetchStatuses(endpoints, fetchFn);

    // All 5 fetchFn calls must be in flight immediately BEFORE any promise resolves
    expect(inFlight).toBe(5);
    expect(calledUrls).toEqual([
      'http://node1:4001/status',
      'http://node2:4002/status',
      'http://node3:4003/status',
      'http://node4:4004/status',
      'http://node5:4005/status',
    ]);

    // Settle out of order
    deferredByUrl.get('http://node5:4005/status')!.reject('network error');
    deferredByUrl.get('http://node2:4002/status')!.resolve({
      ok: false,
      status: 500,
      json: async () => ({ error: 'boom' }),
    });
    deferredByUrl.get('http://node4:4004/status')!.resolve({
      ok: true,
      status: 200,
      json: async () => null,
    });
    deferredByUrl.get('http://node3:4003/status')!.reject(new Error('ECONNREFUSED'));
    deferredByUrl.get('http://node1:4001/status')!.resolve({
      ok: true,
      status: 200,
      json: async () => s1,
    });

    const rows = await resultPromise;
    expect(inFlight).toBe(0);
    expect(rows).toEqual([
      { nodeId: 1, status: s1 },
      { nodeId: 2, status: null, error: 'HTTP 500' },
      { nodeId: 3, status: null, error: 'ECONNREFUSED' },
      { nodeId: 4, status: null, error: 'Invalid status payload' },
      { nodeId: 5, status: null, error: 'network error' },
    ]);
  });

  it('UT-M9-02-04 fetchStatuses times out hung nodes after timeoutMs and clears timers', async () => {
    jest.useFakeTimers();

    const endpoints: NodeEndpoint[] = [
      { nodeId: 1, baseUrl: 'http://node1:4001' },
      { nodeId: 2, baseUrl: 'http://node2:4002' },
    ];
    const s1 = makeStatus({ nodeId: 1, role: 'GM', leaderId: 1 });

    const fetchFn: StatusFetchFn = (url) => {
      if (url === 'http://node1:4001/status') {
        return Promise.resolve({ ok: true, status: 200, json: async () => s1 });
      }
      return new Promise(() => {});
    };

    const customTimeoutPromise = table.fetchStatuses(endpoints, fetchFn, 500);
    await jest.advanceTimersByTimeAsync(500);
    await expect(customTimeoutPromise).resolves.toEqual([
      { nodeId: 1, status: s1 },
      { nodeId: 2, status: null, error: 'Timeout after 500ms' },
    ]);
    expect(jest.getTimerCount()).toBe(0);

    // Default timeout is 2000ms
    const defaultTimeoutPromise = table.fetchStatuses([{ nodeId: 2, baseUrl: 'http://node2:4002' }], fetchFn);
    await jest.advanceTimersByTimeAsync(2000);
    await expect(defaultTimeoutPromise).resolves.toEqual([
      { nodeId: 2, status: null, error: 'Timeout after 2000ms' },
    ]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('UT-M9-02-05 rejects array [] and incomplete {} NodeStatus payloads', async () => {
    const endpoints: NodeEndpoint[] = [
      { nodeId: 1, baseUrl: 'http://node1:4001' },
      { nodeId: 2, baseUrl: 'http://node2:4002' },
      { nodeId: 3, baseUrl: 'http://node3:4003' },
      { nodeId: 4, baseUrl: 'http://node4:4004' },
      { nodeId: 5, baseUrl: 'http://node5:4005' },
    ];
    const validCandidate = makeStatus({ nodeId: 5, role: 'CANDIDATE', leaderId: null });

    const payloads = new Map<string, unknown>([
      ['http://node1:4001/status', []],
      ['http://node2:4002/status', { role: 'GM' }],
      ['http://node3:4003/status', {}],
      ['http://node4:4004/status', { ...makeStatus({ nodeId: 4 }), term: Number.NaN }],
      ['http://node5:4005/status', validCandidate],
    ]);

    const fetchFn: StatusFetchFn = async (url) => ({
      ok: true,
      status: 200,
      json: async () => payloads.get(url),
    });

    const rows = await table.fetchStatuses(endpoints, fetchFn);
    expect(rows).toEqual([
      { nodeId: 1, status: null, error: 'Invalid status payload' },
      { nodeId: 2, status: null, error: 'Invalid status payload' },
      { nodeId: 3, status: null, error: 'Invalid status payload' },
      { nodeId: 4, status: null, error: 'Invalid status payload' },
      { nodeId: 5, status: validCandidate },
    ]);

    expect(isValidNodeStatus([])).toBe(false);
    expect(isValidNodeStatus({ role: 'GM' })).toBe(false);
    expect(isValidNodeStatus(validCandidate)).toBe(true);
  });

  it('UT-M9-02-06 times out cleanly when res.json() hangs and clears timers', async () => {
    jest.useFakeTimers();

    const endpoints: NodeEndpoint[] = [
      { nodeId: 1, baseUrl: 'http://node1:4001' },
      { nodeId: 2, baseUrl: 'http://node2:4002' },
    ];
    const s1 = makeStatus({ nodeId: 1, role: 'GM', leaderId: 1 });

    const fetchFn: StatusFetchFn = (url) => {
      if (url === 'http://node1:4001/status') {
        return Promise.resolve({ ok: true, status: 200, json: async () => s1 });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => new Promise(() => {}),
      });
    };

    const rowsPromise = table.fetchStatuses(endpoints, fetchFn, 500);
    await jest.advanceTimersByTimeAsync(500);

    await expect(rowsPromise).resolves.toEqual([
      { nodeId: 1, status: s1 },
      { nodeId: 2, status: null, error: 'Timeout after 500ms' },
    ]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('UT-M9-02-07 rejects NodeStatus missing ready, peers, lamport, or with malformed peer or non-integer nodeId', () => {
    const base = makeStatus({ nodeId: 1 });

    const missingReady: Record<string, unknown> = { ...base };
    delete missingReady.ready;
    expect(isValidNodeStatus(missingReady)).toBe(false);

    const missingPeers: Record<string, unknown> = { ...base };
    delete missingPeers.peers;
    expect(isValidNodeStatus(missingPeers)).toBe(false);

    const missingLamport: Record<string, unknown> = { ...base };
    delete missingLamport.lamport;
    expect(isValidNodeStatus(missingLamport)).toBe(false);

    const missingLastOffset: Record<string, unknown> = { ...base };
    delete missingLastOffset.lastOffset;
    expect(isValidNodeStatus(missingLastOffset)).toBe(false);

    expect(isValidNodeStatus({ ...base, nodeId: 1.5 })).toBe(false);
    expect(isValidNodeStatus({ ...base, nodeId: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isValidNodeStatus({ ...base, peers: 'not-an-array' })).toBe(false);
    expect(isValidNodeStatus({ ...base, peers: [null] })).toBe(false);
    expect(isValidNodeStatus({ ...base, peers: [[]] })).toBe(false);
    expect(
      isValidNodeStatus({
        ...base,
        peers: [{ nodeId: Number.NaN, status: 'alive', lastHeardMs: 10 }],
      }),
    ).toBe(false);
    expect(
      isValidNodeStatus({
        ...base,
        peers: [{ nodeId: 2, status: 'dead', lastHeardMs: 10 }],
      }),
    ).toBe(false);
    expect(
      isValidNodeStatus({
        ...base,
        peers: [{ nodeId: 2, status: 'suspected', lastHeardMs: Number.POSITIVE_INFINITY }],
      }),
    ).toBe(false);

    expect(
      isValidNodeStatus({
        ...base,
        peers: [
          { nodeId: 2, status: 'alive', lastHeardMs: 5 },
          { nodeId: 3, status: 'suspected', lastHeardMs: 1500 },
        ],
      }),
    ).toBe(true);
  });

  it('UT-M9-02-08 rejects status payload when payload.nodeId mismatches requested endpoint nodeId', async () => {
    const endpoints: NodeEndpoint[] = [
      { nodeId: 1, baseUrl: 'http://node1:4001' },
      { nodeId: 2, baseUrl: 'http://node2:4002' },
    ];
    const s1 = makeStatus({ nodeId: 1, role: 'GM', leaderId: 1 });
    const wrongNodeStatus = makeStatus({ nodeId: 3, role: 'BACKUP', leaderId: 1 });

    const fetchFn: StatusFetchFn = async (url) => ({
      ok: true,
      status: 200,
      json: async () => (url === 'http://node1:4001/status' ? s1 : wrongNodeStatus),
    });

    const rows = await table.fetchStatuses(endpoints, fetchFn);
    expect(rows).toEqual([
      { nodeId: 1, status: s1 },
      { nodeId: 2, status: null, error: 'Node ID mismatch: expected 2, got 3' },
    ]);
  });
});
