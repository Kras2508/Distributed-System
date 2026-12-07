import {
  LogMerger,
  type LogFetchFn,
  type NodeLogFetchResult,
  type NodeLogItem,
  type NodeLogSource,
} from '../../../src/admin/log-merger';

function makeSources(): NodeLogSource[] {
  return [
    { nodeId: 5, baseUrl: 'http://node-5:3005/' },
    { nodeId: 1, baseUrl: 'http://node-1:3001' },
    { nodeId: 3, url: 'http://node-3:3003' },
    { nodeId: 2, baseUrl: 'http://node-2:3002' },
    { nodeId: 4, url: 'http://node-4:3004/' },
  ];
}

describe('UT-M9-02 LogMerger', () => {
  const merger = new LogMerger();

  afterEach(() => {
    jest.useRealTimers();
  });

  it('UT-M9-02 merges logs from 5 nodes sorted strictly by (lamport, nodeId, offset) including lamport ties', async () => {
    const requestedUrls: string[] = [];
    const responses: Record<string, unknown> = {
      'http://node-1:3001/log?from=10': [
        { lamport: 5, offset: 2, term: 1, type: 'PhaseStarted', requestId: 'r-2' },
        { lamport: 2, offset: 1, term: 1, type: 'NoOp' },
      ],
      'http://node-2:3002/log?from=10': {
        entries: [
          { nodeId: 2, lamport: 5, offset: 1, term: 1, type: 'PlayerJoined', clientId: 'p1', payload: { name: 'Alice' } },
        ],
      },
      'http://node-3:3003/log?from=10': [
        { lamport: 5, offset: 3, term: 2, type: 'CastVote' },
        { lamport: 5, offset: 1, term: 2, type: 'NightAction' },
      ],
      'http://node-4:3004/log?from=10': [
        { lamport: 3, offset: 4, term: 1, type: 'GameStarted' },
      ],
      'http://node-5:3005/log?from=10': [
        { lamport: 5, offset: 0, term: 1, type: 'NoOp' },
      ],
    };

    const fetchFn: LogFetchFn = async (url) => {
      requestedUrls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => responses[url],
      };
    };

    const timeline = await merger.fetchAndMerge(makeSources(), fetchFn, 10);

    expect(requestedUrls).toHaveLength(5);
    expect(requestedUrls).toEqual(
      expect.arrayContaining([
        'http://node-1:3001/log?from=10',
        'http://node-2:3002/log?from=10',
        'http://node-3:3003/log?from=10',
        'http://node-4:3004/log?from=10',
        'http://node-5:3005/log?from=10',
      ]),
    );
    expect(timeline.downNodes).toEqual([]);
    expect(timeline.warnings).toEqual([]);
    expect(
      timeline.entries.map((e) => [e.lamport, e.nodeId, e.offset, e.type]),
    ).toEqual([
      [2, 1, 1, 'NoOp'],
      [3, 4, 4, 'GameStarted'],
      [5, 1, 2, 'PhaseStarted'],
      [5, 2, 1, 'PlayerJoined'],
      [5, 3, 1, 'NightAction'],
      [5, 3, 3, 'CastVote'],
      [5, 5, 0, 'NoOp'],
    ]);
    expect(timeline.entries[2].requestId).toBe('r-2');
    expect(timeline.entries[3].clientId).toBe('p1');
    expect(timeline.entries[3].payload).toEqual({ name: 'Alice' });

    const rendered = merger.format(timeline).split('\n');
    expect(rendered[0]).toBe('[L2] node-1 offset=1 term=1 NoOp');
    expect(rendered[2]).toBe('[L5] node-1 offset=2 term=1 PhaseStarted req=r-2');
    expect(rendered[3]).toBe('[L5] node-2 offset=1 term=1 PlayerJoined client=p1');
  });

  it('UT-M9-02 marks unreachable, HTTP 500, and invalid-payload nodes as down without breaking healthy logs', async () => {
    const fetchFn: LogFetchFn = async (url) => {
      if (url.includes('node-2')) {
        throw new Error('ECONNREFUSED');
      }
      if (url.includes('node-4')) {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
      }
      if (url.includes('node-5')) {
        return { ok: true, status: 200, json: async () => ({ bad: true }) };
      }
      if (url.includes('node-1')) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ lamport: 1, offset: 0, term: 1, type: 'NoOp' }],
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [{ lamport: 4, offset: 1, term: 1, type: 'PhaseClosed' }],
      };
    };

    const timeline = await merger.fetchAndMerge(makeSources(), fetchFn);

    expect(timeline.entries.map((e) => [e.lamport, e.nodeId])).toEqual([
      [1, 1],
      [4, 3],
    ]);
    expect(timeline.downNodes).toEqual([
      { nodeId: 2, error: 'ECONNREFUSED' },
      { nodeId: 4, error: 'HTTP 500' },
      { nodeId: 5, error: 'Invalid log payload' },
    ]);

    const output = merger.format(timeline);
    expect(output).toContain('[L1] node-1 offset=0 term=1 NoOp');
    expect(output).toContain('[L4] node-3 offset=1 term=1 PhaseClosed');
    expect(output).toContain('node-2 down (ECONNREFUSED)');
    expect(output).toContain('node-4 down (HTTP 500)');
    expect(output).toContain('node-5 down (Invalid log payload)');
  });

  it('UT-M9-02 handles all nodes down and invalid response shapes cleanly', async () => {
    const fetchFn: LogFetchFn = async (url) => {
      if (url.includes('node-1')) {
        throw 'socket hang up';
      }
      if (url.includes('node-2')) {
        return null as unknown as ReturnType<LogFetchFn>;
      }
      if (url.includes('node-3')) {
        return {
          ok: true,
          status: 200,
          json: async () => {
            throw new Error('Unexpected token < in JSON');
          },
        };
      }
      if (url.includes('node-4')) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ lamport: 'bad', offset: 0, term: 1, type: 'NoOp' }],
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [{ nodeId: 'bad', lamport: 1, offset: 0, term: 1, type: 'NoOp' }],
      };
    };

    const timeline = await merger.fetchAndMerge(makeSources(), fetchFn);

    expect(timeline.entries).toEqual([]);
    expect(timeline.downNodes).toEqual([
      { nodeId: 1, error: 'socket hang up' },
      { nodeId: 2, error: 'Invalid fetch response' },
      { nodeId: 3, error: 'Unexpected token < in JSON' },
      { nodeId: 4, error: 'Invalid log entry' },
      { nodeId: 5, error: 'Invalid log entry' },
    ]);
    expect(merger.format(timeline).split('\n')).toEqual([
      'node-1 down (socket hang up)',
      'node-2 down (Invalid fetch response)',
      'node-3 down (Unexpected token < in JSON)',
      'node-4 down (Invalid log entry)',
      'node-5 down (Invalid log entry)',
    ]);
  });

  it('UT-M9-02 handles empty logs and empty node lists cleanly', async () => {
    const fetchFn: LogFetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => [],
    });

    const emptyLogs = await merger.fetchAndMerge(makeSources(), fetchFn);
    expect(emptyLogs).toEqual({ entries: [], downNodes: [], warnings: [] });
    expect(merger.format(emptyLogs)).toBe('');

    const noNodes = await merger.fetchAndMerge([], fetchFn);
    expect(noNodes).toEqual({ entries: [], downNodes: [], warnings: [] });
  });

  it('UT-M9-02 merge attaches missing nodeId and sorts entries and downNodes without mutating inputs', () => {
    const entryWithoutNodeId = {
      lamport: 7,
      offset: 2,
      term: 3,
      type: 'VoteTallied',
    } as unknown as NodeLogItem;

    const results: NodeLogFetchResult[] = [
      { nodeId: 4, ok: false, error: 'timeout' },
      { nodeId: 2, ok: true, entries: [entryWithoutNodeId] },
      { nodeId: 1, ok: false, error: 'HTTP 503' },
    ];

    const timeline = merger.merge(results);

    expect(timeline.entries).toEqual([
      { nodeId: 2, lamport: 7, offset: 2, term: 3, type: 'VoteTallied' },
    ]);
    expect(timeline.downNodes).toEqual([
      { nodeId: 1, error: 'HTTP 503' },
      { nodeId: 4, error: 'timeout' },
    ]);
    expect(timeline.warnings).toEqual([]);
    expect((entryWithoutNodeId as Partial<NodeLogItem>).nodeId).toBeUndefined();
  });

  it('UT-M9-02 times out hung nodes while merging healthy nodes cleanly', async () => {
    jest.useFakeTimers();

    const sources: NodeLogSource[] = [
      { nodeId: 1, baseUrl: 'http://node-1:3001' },
      { nodeId: 2, baseUrl: 'http://node-2:3002' },
      { nodeId: 3, baseUrl: 'http://node-3:3003' },
    ];

    const fetchFn: LogFetchFn = (url) => {
      if (url.includes('node-2')) {
        return new Promise(() => {});
      }
      if (url.includes('node-1')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [{ lamport: 2, offset: 0, term: 1, type: 'NoOp' }],
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => [{ lamport: 1, offset: 0, term: 1, type: 'GameStarted' }],
      });
    };

    const timelinePromise = merger.fetchAndMerge(sources, fetchFn, 0, 500);
    await jest.advanceTimersByTimeAsync(500);
    const timeline = await timelinePromise;

    expect(jest.getTimerCount()).toBe(0);
    expect(timeline.entries.map((e) => [e.lamport, e.nodeId, e.type])).toEqual([
      [1, 3, 'GameStarted'],
      [2, 1, 'NoOp'],
    ]);
    expect(timeline.downNodes).toEqual([
      { nodeId: 2, error: 'Timeout after 500ms' },
    ]);
    expect(merger.format(timeline)).toContain('node-2 down (Timeout after 500ms)');
  });

  it('UT-M9-02 times out nodes that send HTTP 200 headers and stall the json() body while merging healthy nodes', async () => {
    jest.useFakeTimers();

    const sources: NodeLogSource[] = [
      { nodeId: 1, baseUrl: 'http://node-1:3001' },
      { nodeId: 2, baseUrl: 'http://node-2:3002' },
      { nodeId: 3, baseUrl: 'http://node-3:3003' },
    ];

    const fetchFn: LogFetchFn = (url) => {
      if (url.includes('node-2')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise(() => {}),
        });
      }
      if (url.includes('node-1')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [{ lamport: 2, offset: 0, term: 1, type: 'NoOp' }],
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => [{ lamport: 1, offset: 0, term: 1, type: 'GameStarted' }],
      });
    };

    const timelinePromise = merger.fetchAndMerge(sources, fetchFn, 0, 500);
    await jest.advanceTimersByTimeAsync(500);
    const timeline = await timelinePromise;

    expect(jest.getTimerCount()).toBe(0);
    expect(timeline.entries.map((e) => [e.lamport, e.nodeId, e.type])).toEqual([
      [1, 3, 'GameStarted'],
      [2, 1, 'NoOp'],
    ]);
    expect(timeline.downNodes).toEqual([
      { nodeId: 2, error: 'Timeout after 500ms' },
    ]);
    expect(timeline.warnings).toEqual([]);
    expect(merger.format(timeline)).toContain('node-2 down (Timeout after 500ms)');
  });

  it('UT-M9-02 preserves valid entries and reports warnings (not downNodes) on mixed valid and malformed entries', async () => {
    const sources: NodeLogSource[] = [
      { nodeId: 3, baseUrl: 'http://node-3:3003' },
      { nodeId: 1, baseUrl: 'http://node-1:3001' },
      { nodeId: 2, baseUrl: 'http://node-2:3002' },
    ];
    const validEntry = { lamport: 3, offset: 1, term: 1, type: 'PhaseStarted' };

    const fetchFn: LogFetchFn = async (url) => {
      if (url.includes('node-3')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { lamport: 4, offset: 0, term: 1, type: 'VoteTallied' },
            { bad: 1 },
            { bad: 2 },
          ],
        };
      }
      if (url.includes('node-1')) {
        return {
          ok: true,
          status: 200,
          json: async () => [validEntry, { bad: true }],
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [{ lamport: 1, offset: 0, term: 1, type: 'NoOp' }],
      };
    };

    const timeline = await merger.fetchAndMerge(sources, fetchFn);

    expect(timeline.entries).toEqual([
      { nodeId: 2, lamport: 1, offset: 0, term: 1, type: 'NoOp' },
      { nodeId: 1, lamport: 3, offset: 1, term: 1, type: 'PhaseStarted' },
      { nodeId: 3, lamport: 4, offset: 0, term: 1, type: 'VoteTallied' },
    ]);
    expect(timeline.downNodes).toEqual([]);
    expect(timeline.warnings).toEqual([
      { nodeId: 1, skippedCount: 1 },
      { nodeId: 3, skippedCount: 2 },
    ]);
    expect(merger.format(timeline).split('\n')).toEqual([
      '[L1] node-2 offset=0 term=1 NoOp',
      '[L3] node-1 offset=1 term=1 PhaseStarted',
      '[L4] node-3 offset=0 term=1 VoteTallied',
      'node-1 warning (skipped 1 invalid log entry(ies))',
      'node-3 warning (skipped 2 invalid log entry(ies))',
    ]);
  });
});
