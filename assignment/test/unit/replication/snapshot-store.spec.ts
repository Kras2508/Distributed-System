import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SnapshotData } from '../../../src/shared/ports/hooks.port';
import { SnapshotStore, type SnapshotFsOps } from '../../../src/replication/snapshot-store';

/** Test-only canonical JSON: snapshot `state` is the game's canonical JSON string (hooks.port). */
function stateOf(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stateOf(v)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${stateOf(rec[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
/** `stateHash = sha256(state)` over the exact string (hooks.port, docs/05 §5.4). */
const sha256 = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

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

  it('UT-M4-04 load reports why snapshot.json is discarded through onDiscard', async () => {
    const dir = await makeTempDir();
    const reasons: string[] = [];
    const store = new SnapshotStore(dir, { onDiscard: (r) => reasons.push(r) });
    const snapshotPath = path.join(dir, 'snapshot.json');

    expect(await store.load()).toBeNull();
    expect(reasons).toEqual([]);

    await fsPromises.writeFile(snapshotPath, '{ not json', 'utf8');
    expect(await store.load()).toBeNull();
    await fsPromises.writeFile(snapshotPath, JSON.stringify({ lastIncludedOffset: -1 }), 'utf8');
    expect(await store.load()).toBeNull();
    const state = stateOf({ round: 2 });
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
    const store = new SnapshotStore(dir);
    const state = stateOf({
      gameId: 'g-1',
      phase: 'DAY',
      round: 3,
      players: [
        { id: 'p1', alive: true },
        { id: 'p2', alive: false },
      ],
    });
    const snapshot: SnapshotData = {
      lastIncludedOffset: 42,
      lastIncludedTerm: 5,
      state,
      stateHash: sha256(state),
    };

    await store.save(snapshot);
    const loaded = await store.load();

    expect(loaded).toEqual(snapshot);

    // Overwriting with a newer snapshot succeeds and returns the latest snapshot.
    const nextState = stateOf({ gameId: 'g-1', phase: 'NIGHT', round: 4 });
    const nextSnapshot: SnapshotData = {
      lastIncludedOffset: 60,
      lastIncludedTerm: 6,
      state: nextState,
      stateHash: sha256(nextState),
    };
    await store.save(nextSnapshot);
    expect(await store.load()).toEqual(nextSnapshot);
  });

  it('UT-M4-04 load returns null when state is tampered or stateHash does not match', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir);
    const state = stateOf({ round: 1, alive: ['p1', 'p2'] });
    const snapshot: SnapshotData = {
      lastIncludedOffset: 10,
      lastIncludedTerm: 2,
      state,
      stateHash: sha256(state),
    };
    await store.save(snapshot);

    const snapshotPath = path.join(dir, 'snapshot.json');
    const saved = JSON.parse(await fsPromises.readFile(snapshotPath, 'utf8')) as SnapshotData;
    saved.state = stateOf({ round: 1, alive: ['p1'] });
    await fsPromises.writeFile(snapshotPath, JSON.stringify(saved), 'utf8');

    expect(await store.load()).toBeNull();

    // Also test a wrong hash with an untampered state.
    await fsPromises.writeFile(
      snapshotPath,
      JSON.stringify({ ...snapshot, stateHash: 'deadbeef' }),
      'utf8',
    );
    expect(await store.load()).toBeNull();

    await store.save(snapshot);
    expect(await store.load()).toEqual(snapshot);
  });

  it('UT-M4-04 load returns null when snapshot file is missing, corrupt JSON, or invalid schema', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir);
    const snapshotPath = path.join(dir, 'snapshot.json');

    expect(await store.load()).toBeNull();

    await fsPromises.writeFile(snapshotPath, '{not valid json', 'utf8');
    expect(await store.load()).toBeNull();

    // Every candidate carries the CORRECT hash for its state, so only the schema check can reject it.
    const reasons: string[] = [];
    const schemaStore = new SnapshotStore(dir, { onDiscard: (r) => reasons.push(r) });
    const state = stateOf({ round: 1 });
    const good = { lastIncludedOffset: 1, lastIncludedTerm: 1, state, stateHash: sha256(state) };
    const invalidSchemas: unknown[] = [
      null,
      [],
      { ...good, lastIncludedOffset: -1 },
      { ...good, lastIncludedTerm: -2 },
      { ...good, lastIncludedOffset: 1.5 },
      { ...good, lastIncludedTerm: '1' },
      { ...good, stateHash: '' },
      { lastIncludedOffset: 1, lastIncludedTerm: 1, stateHash: sha256('') },
      // A parsed object instead of the canonical JSON string, even with the hash of that string.
      { ...good, state: JSON.parse(state) as unknown },
      { ...good, state: 42 },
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

  it('UT-M4-04 load ignores leftover snapshot.json.tmp even if it contains valid or corrupt data', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir);
    const tmpPath = path.join(dir, 'snapshot.json.tmp');

    const tmpState = stateOf({ round: 99 });
    const validTmpSnapshot: SnapshotData = {
      lastIncludedOffset: 99,
      lastIncludedTerm: 9,
      state: tmpState,
      stateHash: sha256(tmpState),
    };
    await fsPromises.writeFile(tmpPath, JSON.stringify(validTmpSnapshot), 'utf8');

    // Without snapshot.json, load must ignore snapshot.json.tmp and return null.
    expect(await store.load()).toBeNull();

    // With a valid snapshot.json and a corrupt snapshot.json.tmp, load must still read snapshot.json.
    const realState = stateOf({ round: 5 });
    const realSnapshot: SnapshotData = {
      lastIncludedOffset: 25,
      lastIncludedTerm: 3,
      state: realState,
      stateHash: sha256(realState),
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
    const state = stateOf({ round: 2 });
    const snapshot: SnapshotData = {
      lastIncludedOffset: 12,
      lastIncludedTerm: 4,
      state,
      stateHash: sha256(state),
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
    const validState = stateOf({ ok: true });
    const validHash = sha256(validState);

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

  it('UT-M4-04 save rejects mismatched stateHash and non-string state before calling fs.open()', async () => {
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
        state: stateOf({ round: 1 }),
        stateHash: 'mismatched-hash',
      }),
    ).rejects.toThrow('Invalid snapshot stateHash: does not match computed hash');

    // A GameState object (not its canonical JSON string) is rejected even with a plausible hash.
    const gameState = { round: 2 };
    await expect(
      store.save({ lastIncludedOffset: 2, lastIncludedTerm: 1, state: gameState, stateHash: sha256(stateOf(gameState)) }),
    ).rejects.toThrow('Invalid snapshot state: must be the canonical JSON string of GameState (hooks.port)');

    expect(openCalls).toBe(0);
    expect(mkdirCalls).toBe(0);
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
    const state1 = stateOf({ round: 10, phase: 'DAY' });
    const snap1: SnapshotData = {
      lastIncludedOffset: 10,
      lastIncludedTerm: 2,
      state: state1,
      stateHash: sha256(state1),
    };
    const state2 = stateOf({ round: 11, phase: 'NIGHT' });
    const snap2: SnapshotData = {
      lastIncludedOffset: 20,
      lastIncludedTerm: 3,
      state: state2,
      stateHash: sha256(state2),
    };

    const concurrentSaves = Promise.all([store.save(snap1), store.save(snap2)]);
    await firstSyncStarted;
    expect(openCount).toBe(1);

    releaseFirstSync();
    await concurrentSaves;

    expect(openCount).toBe(2);
    expect(await store.load()).toEqual(snap2);
  });

  it('UT-M4-04 save and load support canonical JSON string state without double-quoting hash', async () => {
    const dir = await makeTempDir();
    const store = new SnapshotStore(dir);
    // Same shape as the game's canonical JSON (Map wrapped in `__type`, docs/05 §5.4); the store never parses it.
    const raw = '{"phase":"DAY","players":{"__type":"Map","entries":[["p1",{"alive":true}],["p2",{"alive":false}]]},"round":4}';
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
});
