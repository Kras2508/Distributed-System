import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SnapshotData } from '../../../src/shared/ports/hooks.port';
import {
  SnapshotStore,
  type SnapshotFsOps,
  canonicalJson,
  computeStateHash,
} from '../../../src/replication/snapshot-store';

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

  it('UT-M4-04 canonicalJson and computeStateHash are deterministic across key, Map, and Set ordering', () => {
    const stateA = {
      round: 2,
      phase: 'NIGHT',
      players: new Map([
        ['p2', { alive: true, role: 'WOLF' }],
        ['p1', { role: 'SEER', alive: true }],
      ]),
      tags: new Set(['beta', 'alpha']),
      meta: { z: 1, a: [true, null, 'ok', undefined], omitted: undefined },
    };
    const stateB = {
      meta: { a: [true, null, 'ok', undefined], z: 1 },
      tags: new Set(['alpha', 'beta']),
      players: new Map([
        ['p1', { alive: true, role: 'SEER' }],
        ['p2', { role: 'WOLF', alive: true }],
      ]),
      phase: 'NIGHT',
      round: 2,
    };

    expect(canonicalJson(stateA)).toBe(canonicalJson(stateB));
    expect(computeStateHash(stateA)).toBe(computeStateHash(stateB));
    expect(canonicalJson(new Map([[2, 'two'], [10, 'ten']]))).toBe('{"__type":"Map","entries":[[10,"ten"],[2,"two"]]}');
    expect(canonicalJson(new Map([[10, 'ten'], [2, 'two']]))).toBe('{"__type":"Map","entries":[[10,"ten"],[2,"two"]]}');
    expect(canonicalJson(new Set(['b', 'a']))).toBe('{"__type":"Set","values":["a","b"]}');
    expect(canonicalJson(new Date('2026-01-02T03:04:05.000Z'))).toBe('"2026-01-02T03:04:05.000Z"');
    expect(canonicalJson(Number.NaN)).toBe('null');
    expect(canonicalJson(123n)).toBe('"123"');
  });

  it('UT-M4-04 canonicalJson and computeStateHash match the game-layer canonical hash golden vector', () => {
    // Golden vector produced by src/game/hash.ts (hashState) for the same state; both layers must agree (docs/05).
    const state = {
      round: 2,
      phase: 'NIGHT',
      players: new Map<string, unknown>([
        ['p2', { alive: true, role: 'WOLF' }],
        ['p1', { role: 'SEER', alive: true, votes: new Set(['p3', 'p2']) }],
      ]),
      byRound: new Map<number, unknown>([
        [10, new Set(['x'])],
        [2, new Set(['y', 'a"b', 'a#b'])],
      ]),
      meta: { z: -0, a: [true, null, 'ok'], omitted: undefined },
    };

    expect(canonicalJson(state)).toBe(
      '{"byRound":{"__type":"Map","entries":[[10,{"__type":"Set","values":["x"]}],[2,{"__type":"Set","values":["a#b","a\\"b","y"]}]]},' +
        '"meta":{"a":[true,null,"ok"],"z":0},"phase":"NIGHT",' +
        '"players":{"__type":"Map","entries":[["p1",{"alive":true,"role":"SEER","votes":{"__type":"Set","values":["p2","p3"]}}],["p2",{"alive":true,"role":"WOLF"}]]},' +
        '"round":2}',
    );
    expect(computeStateHash(state)).toBe('f4c04081af741b1be9e1db719aa61302abc697471242f850c0365cd177bc9f94');
  });

  it('UT-M4-04 save and load round-trip preserves offset, term, state, and stateHash', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir);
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
    const store = new SnapshotStore(dir);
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

    // Also test wrong hash with untampered state and custom verifyHash hook.
    await fsPromises.writeFile(
      snapshotPath,
      JSON.stringify({ ...snapshot, stateHash: 'deadbeef' }),
      'utf8',
    );
    expect(await store.load()).toBeNull();

    await store.save(snapshot);
    const customStore = new SnapshotStore(dir, { verifyHash: () => false });
    expect(await customStore.load()).toBeNull();
  });

  it('UT-M4-04 load returns null when snapshot file is missing, corrupt JSON, or invalid schema', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir);
    const snapshotPath = path.join(dir, 'snapshot.json');

    expect(await store.load()).toBeNull();

    await fsPromises.writeFile(snapshotPath, '{not valid json', 'utf8');
    expect(await store.load()).toBeNull();

    const invalidSchemas: unknown[] = [
      null,
      [],
      { lastIncludedOffset: -1, lastIncludedTerm: 1, state: {}, stateHash: 'abc' },
      { lastIncludedOffset: 1, lastIncludedTerm: -2, state: {}, stateHash: 'abc' },
      { lastIncludedOffset: 1.5, lastIncludedTerm: 1, state: {}, stateHash: 'abc' },
      { lastIncludedOffset: 1, lastIncludedTerm: 1, state: {}, stateHash: '' },
      { lastIncludedOffset: 1, lastIncludedTerm: 1, stateHash: 'abc' },
    ];
    for (const candidate of invalidSchemas) {
      await fsPromises.writeFile(snapshotPath, JSON.stringify(candidate), 'utf8');
      expect(await store.load()).toBeNull();
    }
  });

  it('UT-M4-04 load ignores leftover snapshot.json.tmp even if it contains valid or corrupt data', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir);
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

    const store = new SnapshotStore(dir, { fs: mockFs });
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

    const store = new SnapshotStore('/virtual/node-2', { fs: failingFs });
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

    const store = new SnapshotStore('/virtual/node-3', { fs: mockFs });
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
      verifyHash: () => false,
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

    const store = new SnapshotStore(dir, { fs: mockFs });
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
    const store = new SnapshotStore(dir);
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
    const store = new SnapshotStore(dir);
    const gameState = {
      round: 4,
      phase: 'DAY',
      players: new Map([
        ['p1', { alive: true, role: 'VILLAGER' }],
        ['p2', { alive: true, role: 'WOLF' }],
      ]),
    };
    const raw = canonicalJson(gameState);
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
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

    const store = new SnapshotStore('/virtual/node-5', { fs: mockFs });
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
    const store = new SnapshotStore(dir);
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
