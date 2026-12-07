import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SnapshotData } from '../../../src/shared/ports/hooks.port';
import { SnapshotStore, type SnapshotFsOps } from '../../../src/replication/snapshot-store';

/**
 * Test-only stand-in for the game layer's hash algorithm. SnapshotStore must use whatever
 * algorithm it is given (the real one lives in src/game and is injected by src/bootstrap).
 */
function testCanonical(value: unknown): string {
  if (value instanceof Map) {
    return testCanonical([...value.entries()].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)));
  }
  if (value instanceof Set) return testCanonical([...value].map((v) => testCanonical(v)).sort());
  if (Array.isArray(value)) return `[${value.map((v) => testCanonical(v)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${testCanonical(rec[k])}`).join(',')}}`;
  }
  if (typeof value === 'bigint') return `${value}n`;
  return JSON.stringify(value) ?? 'null';
}
const sha256 = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const computeStateHash = (state: unknown): string => sha256(testCanonical(state));
const hashState = computeStateHash;

describe('UT-M4-04 SnapshotStore', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'wolfnet-snapshot-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fsPromises.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('UT-M4-04 save and load hash object state only through the injected hashState', async () => {
    const dir = await makeTempDir();
    const calls: unknown[] = [];
    const store = new SnapshotStore(dir, {
      hashState: (state) => {
        calls.push(state);
        return 'h:' + testCanonical(state).length;
      },
    });
    const state = { round: 1, players: new Map([['p1', { alive: true }]]) };
    const stateHash = 'h:' + testCanonical(state).length;

    await store.save({ lastIncludedOffset: 3, lastIncludedTerm: 1, state, stateHash });
    const loaded = await store.load();

    expect(loaded?.stateHash).toBe(stateHash);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(state);
    // A store wired with a different algorithm discards the same file instead of trusting it.
    const reasons: string[] = [];
    const other = new SnapshotStore(dir, { hashState: computeStateHash, onDiscard: (r) => reasons.push(r) });
    expect(await other.load()).toBeNull();
    expect(reasons).toEqual(['snapshot.json stateHash does not match its state']);
  });

  it('UT-M4-04 object state without an injected hashState is rejected on save and discarded on load', async () => {
    const dir = await makeTempDir();
    const reasons: string[] = [];
    const bare = new SnapshotStore(dir, { onDiscard: (r) => reasons.push(r) });
    const state = { round: 1 };
    await expect(
      bare.save({ lastIncludedOffset: 1, lastIncludedTerm: 1, state, stateHash: computeStateHash(state) }),
    ).rejects.toThrow('SnapshotStore needs deps.hashState to hash a non-string state');

    await new SnapshotStore(dir, { hashState }).save({
      lastIncludedOffset: 1,
      lastIncludedTerm: 1,
      state,
      stateHash: computeStateHash(state),
    });
    expect(await bare.load()).toBeNull();
    expect(reasons).toEqual(['cannot hash snapshot state: SnapshotStore needs deps.hashState to hash a non-string state']);
  });

  it('UT-M4-04 load reports why snapshot.json is discarded through onDiscard', async () => {
    const dir = await makeTempDir();
    const reasons: string[] = [];
    const store = new SnapshotStore(dir, { hashState, onDiscard: (r) => reasons.push(r) });
    const snapshotPath = path.join(dir, 'snapshot.json');

    expect(await store.load()).toBeNull();
    expect(reasons).toEqual([]);

    await fsPromises.writeFile(snapshotPath, '{ not json', 'utf8');
    expect(await store.load()).toBeNull();
    await fsPromises.writeFile(snapshotPath, JSON.stringify({ lastIncludedOffset: -1 }), 'utf8');
    expect(await store.load()).toBeNull();
    const state = { round: 2 };
    await fsPromises.writeFile(
      snapshotPath,
      JSON.stringify({ lastIncludedOffset: 1, lastIncludedTerm: 1, state, stateHash: 'deadbeef' }),
      'utf8',
    );
    expect(await store.load()).toBeNull();

    expect(reasons).toEqual([
      'snapshot.json is not valid JSON',
      'snapshot.json has an invalid schema',
      'snapshot.json stateHash does not match its state',
    ]);
  });

  it('UT-M4-04 save and load round-trip preserves offset, term, state, and stateHash', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const state = {
      gameId: 'g-1',
      phase: 'DAY',
      round: 3,
      players: [
        { id: 'p1', alive: true },
        { id: 'p2', alive: false },
      ],
    };
    const snapshot: SnapshotData = {
      lastIncludedOffset: 42,
      lastIncludedTerm: 5,
      state,
      stateHash: computeStateHash(state),
    };

    await store.save(snapshot);
    const loaded = await store.load();

    expect(loaded).toEqual(snapshot);

    // Overwriting with a newer snapshot succeeds and returns the latest snapshot.
    const nextState = { ...state, round: 4, phase: 'NIGHT' };
    const nextSnapshot: SnapshotData = {
      lastIncludedOffset: 60,
      lastIncludedTerm: 6,
      state: nextState,
      stateHash: computeStateHash(nextState),
    };
    await store.save(nextSnapshot);
    expect(await store.load()).toEqual(nextSnapshot);
  });

  it('UT-M4-04 load returns null when state is tampered or stateHash does not match', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const state = { round: 1, alive: ['p1', 'p2'] };
    const snapshot: SnapshotData = {
      lastIncludedOffset: 10,
      lastIncludedTerm: 2,
      state,
      stateHash: computeStateHash(state),
    };
    await store.save(snapshot);

    const snapshotPath = path.join(dir, 'snapshot.json');
    const saved = JSON.parse(await fsPromises.readFile(snapshotPath, 'utf8')) as SnapshotData;
    saved.state = { round: 1, alive: ['p1'] };
    await fsPromises.writeFile(snapshotPath, JSON.stringify(saved), 'utf8');

    expect(await store.load()).toBeNull();

    // Also test wrong hash with untampered state and a store wired with another algorithm.
    await fsPromises.writeFile(
      snapshotPath,
      JSON.stringify({ ...snapshot, stateHash: 'deadbeef' }),
      'utf8',
    );
    expect(await store.load()).toBeNull();

    await store.save(snapshot);
    const customStore = new SnapshotStore(dir, { hashState: () => 'other-algorithm' });
    expect(await customStore.load()).toBeNull();
  });

  it('UT-M4-04 load returns null when snapshot file is missing, corrupt JSON, or invalid schema', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const snapshotPath = path.join(dir, 'snapshot.json');

    expect(await store.load()).toBeNull();

    await fsPromises.writeFile(snapshotPath, '{not valid json', 'utf8');
    expect(await store.load()).toBeNull();

    // Every candidate carries the CORRECT hash for its state, so only the schema check can reject it.
    const reasons: string[] = [];
    const schemaStore = new SnapshotStore(dir, { hashState, onDiscard: (r) => reasons.push(r) });
    const state = { round: 1 };
    const good = { lastIncludedOffset: 1, lastIncludedTerm: 1, state, stateHash: hashState(state) };
    const invalidSchemas: unknown[] = [
      null,
      [],
      { ...good, lastIncludedOffset: -1 },
      { ...good, lastIncludedTerm: -2 },
      { ...good, lastIncludedOffset: 1.5 },
      { ...good, lastIncludedTerm: '1' },
      { ...good, stateHash: '' },
      { lastIncludedOffset: 1, lastIncludedTerm: 1, stateHash: hashState(undefined) },
    ];
    for (const candidate of invalidSchemas) {
      await fsPromises.writeFile(snapshotPath, JSON.stringify(candidate), 'utf8');
      expect(await schemaStore.load()).toBeNull();
    }
    expect(reasons).toEqual(invalidSchemas.map(() => 'snapshot.json has an invalid schema'));

    // Control: the same well-formed snapshot is accepted.
    await fsPromises.writeFile(snapshotPath, JSON.stringify(good), 'utf8');
    expect(await schemaStore.load()).toEqual(good);
  });

  it('UT-M4-04 plain objects that look like Map/Set tags round-trip unchanged', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const state = {
      fakeMap: { __wolfType: 'Map', entries: [['a', 1]] },
      fakeSet: { __wolfType: 'Set', values: [1] },
      nested: { __wolfType: 'Object', entries: [['k', { __wolfType: 'x' }]] },
      realMap: new Map([['p1', { __wolfType: 'Set', values: [] }]]),
    };
    const snapshot: SnapshotData = { lastIncludedOffset: 7, lastIncludedTerm: 2, state, stateHash: hashState(state) };

    await store.save(snapshot);
    const loaded = await store.load();

    expect(loaded).toEqual(snapshot);
    const loadedState = loaded!.state as typeof state;
    expect(loadedState.fakeMap).not.toBeInstanceOf(Map);
    expect(loadedState.fakeSet).not.toBeInstanceOf(Set);
    expect(loadedState.realMap).toBeInstanceOf(Map);
    expect(loadedState.realMap.get('p1')).toEqual({ __wolfType: 'Set', values: [] });
  });

  it('UT-M4-04 load discards a snapshot whose Map/Set/Object tag is malformed', async () => {
    const dir = await makeTempDir();
    const reasons: string[] = [];
    const store = new SnapshotStore(dir, { hashState, onDiscard: (r) => reasons.push(r) });
    const snapshotPath = path.join(dir, 'snapshot.json');
    const malformed = [
      { __wolfType: 'Map', entries: [['only-key']] },
      { __wolfType: 'Set', values: 'not-an-array' },
      { __wolfType: 'Object', entries: [[1, 'non-string key']] },
    ];
    for (const bad of malformed) {
      const intended = { players: new Map([['p1', 1]]) };
      await fsPromises.writeFile(
        snapshotPath,
        JSON.stringify({ lastIncludedOffset: 1, lastIncludedTerm: 1, state: { players: bad }, stateHash: hashState(intended) }),
        'utf8',
      );
      expect(await store.load()).toBeNull();
    }
    expect(reasons).toEqual(malformed.map(() => 'snapshot.json stateHash does not match its state'));
  });

  it('UT-M4-04 load ignores leftover snapshot.json.tmp even if it contains valid or corrupt data', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const tmpPath = path.join(dir, 'snapshot.json.tmp');

    const tmpState = { round: 99 };
    const validTmpSnapshot: SnapshotData = {
      lastIncludedOffset: 99,
      lastIncludedTerm: 9,
      state: tmpState,
      stateHash: computeStateHash(tmpState),
    };
    await fsPromises.writeFile(tmpPath, JSON.stringify(validTmpSnapshot), 'utf8');

    // Without snapshot.json, load must ignore snapshot.json.tmp and return null.
    expect(await store.load()).toBeNull();

    // With a valid snapshot.json and a corrupt snapshot.json.tmp, load must still read snapshot.json.
    const realState = { round: 5 };
    const realSnapshot: SnapshotData = {
      lastIncludedOffset: 25,
      lastIncludedTerm: 3,
      state: realState,
      stateHash: computeStateHash(realState),
    };
    await store.save(realSnapshot);
    await fsPromises.writeFile(tmpPath, '{corrupt tmp', 'utf8');

    expect(await store.load()).toEqual(realSnapshot);
  });

  it('UT-M4-04 save executes open(tmp) -> write -> sync -> close -> rename -> fsyncDir in order', async () => {
    const dir = '/virtual/node-1';
    const events: string[] = [];
    const files = new Map<string, string>();
    let writtenTmp = '';

    const mockFs: SnapshotFsOps = {
      async open(filePath, flags) {
        events.push(`open:${path.basename(filePath)}:${flags}`);
        return {
          async write(data) {
            events.push('write');
            writtenTmp = data;
          },
          async sync() {
            events.push('sync');
          },
          async close() {
            events.push('close');
          },
        };
      },
      async rename(oldPath, newPath) {
        events.push(`rename:${path.basename(oldPath)}->${path.basename(newPath)}`);
        files.set(newPath, writtenTmp);
      },
      async readFile(filePath) {
        const content = files.get(filePath);
        if (content === undefined) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return content;
      },
      async fsyncDir(dirPath) {
        events.push(`fsyncDir:${dirPath}`);
      },
    };

    const store = new SnapshotStore(dir, { fs: mockFs, hashState });
    const state = { round: 2 };
    const snapshot: SnapshotData = {
      lastIncludedOffset: 12,
      lastIncludedTerm: 4,
      state,
      stateHash: computeStateHash(state),
    };

    await store.save(snapshot);

    expect(events).toEqual([
      'open:snapshot.json.tmp:w',
      'write',
      'sync',
      'close',
      'rename:snapshot.json.tmp->snapshot.json',
      `fsyncDir:${dir}`,
    ]);
    expect(await store.load()).toEqual(snapshot);
  });

  it('UT-M4-04 save closes temp handle on sync failure and validates inputs', async () => {
    const events: string[] = [];
    const failingFs: SnapshotFsOps = {
      async open() {
        events.push('open');
        return {
          async write() {
            events.push('write');
          },
          async sync() {
            events.push('sync');
            throw new Error('disk full');
          },
          async close() {
            events.push('close');
          },
        };
      },
      async rename() {
        events.push('rename');
      },
      async readFile() {
        const err = new Error('EACCES') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      },
      async fsyncDir() {
        events.push('fsyncDir');
      },
    };

    const store = new SnapshotStore('/virtual/node-2', { fs: failingFs, hashState });
    const validState = { ok: true };
    const validHash = computeStateHash(validState);

    await expect(
      store.save({ lastIncludedOffset: -1, lastIncludedTerm: 0, state: validState, stateHash: validHash }),
    ).rejects.toThrow();
    await expect(
      store.save({ lastIncludedOffset: 0, lastIncludedTerm: -1, state: validState, stateHash: validHash }),
    ).rejects.toThrow();
    await expect(
      store.save({ lastIncludedOffset: 0, lastIncludedTerm: 0, state: validState, stateHash: '   ' }),
    ).rejects.toThrow();
    await expect(
      store.save({ lastIncludedOffset: 0, lastIncludedTerm: 0, state: undefined, stateHash: validHash }),
    ).rejects.toThrow();

    await expect(
      store.save({ lastIncludedOffset: 1, lastIncludedTerm: 1, state: validState, stateHash: validHash }),
    ).rejects.toThrow('disk full');
    expect(events).toEqual(['open', 'write', 'sync', 'close']);

    await expect(store.load()).rejects.toThrow('EACCES');
  });

  it('UT-M4-04 save rejects mismatched stateHash before calling fs.open()', async () => {
    let openCalls = 0;
    let mkdirCalls = 0;
    const mockFs: SnapshotFsOps = {
      async mkdir() {
        mkdirCalls += 1;
      },
      async open() {
        openCalls += 1;
        throw new Error('fs.open must not be called');
      },
      async rename() {
        throw new Error('fs.rename must not be called');
      },
      async readFile() {
        const err = new Error('ENOENT') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
      async fsyncDir() {
        throw new Error('fs.fsyncDir must not be called');
      },
    };

    const store = new SnapshotStore('/virtual/node-3', { fs: mockFs, hashState });
    await expect(
      store.save({
        lastIncludedOffset: 1,
        lastIncludedTerm: 1,
        state: { round: 1 },
        stateHash: 'mismatched-hash',
      }),
    ).rejects.toThrow('Invalid snapshot stateHash: does not match computed hash');

    expect(openCalls).toBe(0);
    expect(mkdirCalls).toBe(0);

    const customStore = new SnapshotStore('/virtual/node-3', {
      fs: mockFs,
      hashState: () => 'other-algorithm',
    });
    const state = { round: 2 };
    await expect(
      customStore.save({
        lastIncludedOffset: 2,
        lastIncludedTerm: 1,
        state,
        stateHash: computeStateHash(state),
      }),
    ).rejects.toThrow('Invalid snapshot stateHash: does not match computed hash');
    expect(openCalls).toBe(0);
  });

  it('UT-M4-04 concurrent save calls are serialized without clobbering tmp file and load returns latest', async () => {
    const dir = '/virtual/node-4';
    const files = new Map<string, string>();
    let openCount = 0;
    let resolveFirstSyncStarted!: () => void;
    const firstSyncStarted = new Promise<void>((resolve) => {
      resolveFirstSyncStarted = resolve;
    });
    let releaseFirstSync!: () => void;
    const firstSyncGate = new Promise<void>((resolve) => {
      releaseFirstSync = resolve;
    });

    const mockFs: SnapshotFsOps = {
      async open(filePath) {
        openCount += 1;
        const callIndex = openCount;
        return {
          async write(data) {
            files.set(filePath, data);
          },
          async sync() {
            if (callIndex === 1) {
              resolveFirstSyncStarted();
              await firstSyncGate;
            }
          },
          async close() {
            // no-op
          },
        };
      },
      async rename(oldPath, newPath) {
        const tmpData = files.get(oldPath);
        if (tmpData === undefined) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        files.delete(oldPath);
        files.set(newPath, tmpData);
      },
      async readFile(filePath) {
        const content = files.get(filePath);
        if (content === undefined) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return content;
      },
      async fsyncDir() {
        // no-op
      },
    };

    const store = new SnapshotStore(dir, { fs: mockFs, hashState });
    const state1 = { round: 10, phase: 'DAY' };
    const snap1: SnapshotData = {
      lastIncludedOffset: 10,
      lastIncludedTerm: 2,
      state: state1,
      stateHash: computeStateHash(state1),
    };
    const state2 = { round: 11, phase: 'NIGHT' };
    const snap2: SnapshotData = {
      lastIncludedOffset: 20,
      lastIncludedTerm: 3,
      state: state2,
      stateHash: computeStateHash(state2),
    };

    const concurrentSaves = Promise.all([store.save(snap1), store.save(snap2)]);
    await firstSyncStarted;
    expect(openCount).toBe(1);

    releaseFirstSync();
    await concurrentSaves;

    expect(openCount).toBe(2);
    expect(await store.load()).toEqual(snap2);
  });

  it('UT-M4-04 save and load lossless round-trip preserves Map and Set instances in GameState', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const gameState = {
      round: 2,
      phase: 'NIGHT',
      players: new Map([
        ['p1', { role: 'SEER', alive: true }],
        ['p2', { role: 'WOLF', alive: false }],
      ]),
      processed: new Map([
        ['req-1', { offset: 10, ok: true }],
        ['req-2', { offset: 11, ok: false, reason: 'PHASE_CLOSED' }],
      ]),
      tags: new Set(['night-2', 'seer-checked']),
      byRound: new Map([[1, new Set(['p3'])], [2, new Set(['p2'])]]),
    };
    const snapshot: SnapshotData = {
      lastIncludedOffset: 15,
      lastIncludedTerm: 3,
      state: gameState,
      stateHash: computeStateHash(gameState),
    };

    await store.save(snapshot);
    const loaded = await store.load();

    expect(loaded).not.toBeNull();
    expect(loaded!.lastIncludedOffset).toBe(15);
    expect(loaded!.lastIncludedTerm).toBe(3);
    expect(loaded!.stateHash).toBe(snapshot.stateHash);

    const loadedState = loaded!.state as typeof gameState;
    expect(loadedState.players instanceof Map).toBe(true);
    expect(loadedState.processed instanceof Map).toBe(true);
    expect(loadedState.tags instanceof Set).toBe(true);
    expect(loadedState.byRound instanceof Map).toBe(true);
    expect(loadedState.players.get('p1')).toEqual({ role: 'SEER', alive: true });
    expect(loadedState.processed.get('req-2')).toEqual({ offset: 11, ok: false, reason: 'PHASE_CLOSED' });
    expect(loadedState.tags.has('night-2')).toBe(true);
    expect(loadedState.byRound.get(2) instanceof Set).toBe(true);
    expect(loadedState.byRound.get(2)!.has('p2')).toBe(true);
    expect(loaded).toEqual(snapshot);
  });

  it('UT-M4-04 save and load support canonical JSON string state without double-quoting hash', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const gameState = {
      round: 4,
      phase: 'DAY',
      players: new Map([
        ['p1', { alive: true, role: 'VILLAGER' }],
        ['p2', { alive: true, role: 'WOLF' }],
      ]),
    };
    const raw = testCanonical(gameState);
    const hash = sha256(raw);
    const snapshot: SnapshotData = {
      lastIncludedOffset: 30,
      lastIncludedTerm: 4,
      state: raw,
      stateHash: hash,
    };

    await store.save(snapshot);
    const loaded = await store.load();
    expect(loaded).toEqual(snapshot);
    expect(typeof loaded!.state).toBe('string');
    expect(loaded!.state).toBe(raw);

    // Mismatched hash for a canonical JSON string is still rejected on load.
    const snapshotPath = path.join(dir, 'snapshot.json');
    const onDisk = JSON.parse(await fsPromises.readFile(snapshotPath, 'utf8')) as SnapshotData;
    await fsPromises.writeFile(snapshotPath, JSON.stringify({ ...onDisk, state: `${raw} ` }), 'utf8');
    expect(await store.load()).toBeNull();
  });

  it('UT-M4-04 save rejects unsupported types and cycles in state before calling fs.open()', async () => {
    let openCalls = 0;
    let mkdirCalls = 0;
    const mockFs: SnapshotFsOps = {
      async mkdir() {
        mkdirCalls += 1;
      },
      async open() {
        openCalls += 1;
        throw new Error('fs.open must not be called');
      },
      async rename() {
        throw new Error('fs.rename must not be called');
      },
      async readFile() {
        const err = new Error('ENOENT') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
      async fsyncDir() {
        throw new Error('fs.fsyncDir must not be called');
      },
    };

    const store = new SnapshotStore('/virtual/node-5', { fs: mockFs, hashState });
    const cyclicObj: Record<string, unknown> = { ok: true };
    cyclicObj.self = cyclicObj;
    const cyclicArr: unknown[] = [1];
    cyclicArr.push(cyclicArr);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set('self', cyclicMap);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);

    class CustomState {
      constructor(public readonly round: number) {}
    }

    const invalidStates: Array<{ state: unknown; skipHash?: boolean }> = [
      { state: { createdAt: new Date('2026-01-02T03:04:05.000Z') } },
      { state: { seq: 42n } },
      { state: { fn: () => 'bad' } },
      { state: { sym: Symbol('s') } },
      { state: { score: Number.NaN } },
      { state: { max: Number.POSITIVE_INFINITY } },
      { state: { min: Number.NEGATIVE_INFINITY } },
      { state: { list: [1, undefined] } },
      { state: new Map([['bad', undefined]]) },
      { state: new Set([undefined]) },
      { state: { custom: { a: 1, toJSON: () => ({ b: 2 }) } } },
      { state: { pattern: /wolf/ } },
      { state: new CustomState(3) },
      { state: cyclicObj, skipHash: true },
      { state: cyclicArr, skipHash: true },
      { state: cyclicMap, skipHash: true },
      { state: cyclicSet, skipHash: true },
    ];

    for (const { state, skipHash } of invalidStates) {
      await expect(
        store.save({
          lastIncludedOffset: 1,
          lastIncludedTerm: 1,
          state,
          stateHash: skipHash ? 'placeholder-hash' : computeStateHash(state),
        }),
      ).rejects.toThrow(/Invalid snapshot state:/);
    }

    expect(openCalls).toBe(0);
    expect(mkdirCalls).toBe(0);
  });

  it('UT-M4-04 save allows shared non-cyclic references, null-prototype objects, and optional undefined fields', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir, { hashState });
    const sharedRole = { team: 'VILLAGE', alive: true };
    const sharedSet = new Set(['tag-a']);
    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { code: 200 });
    const state = {
      players: { p1: sharedRole, p2: sharedRole },
      tagsA: sharedSet,
      tagsB: sharedSet,
      extra: nullProto,
      winner: undefined,
    };
    const snapshot: SnapshotData = {
      lastIncludedOffset: 7,
      lastIncludedTerm: 2,
      state,
      stateHash: computeStateHash(state),
    };

    await store.save(snapshot);
    const loaded = await store.load();
    expect(loaded).toEqual({
      lastIncludedOffset: 7,
      lastIncludedTerm: 2,
      state: {
        players: { p1: sharedRole, p2: sharedRole },
        tagsA: new Set(['tag-a']),
        tagsB: new Set(['tag-a']),
        extra: { code: 200 },
      },
      stateHash: snapshot.stateHash,
    });
  });
});
