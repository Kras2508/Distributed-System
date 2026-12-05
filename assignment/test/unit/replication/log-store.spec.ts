import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LogEntry } from '../../../src/shared/ports/action-log.port';
import { defaultFsOps, LogStore, type FsFileHandle, type FsOps } from '../../../src/replication/log-store';

function makeEntry(offset: number, term: number, targetId = `p${offset}`): LogEntry<'CastVote'> {
  return {
    offset,
    term,
    type: 'CastVote',
    requestId: `req-${offset}`,
    clientId: 'p1',
    clientSeq: offset,
    payload: { targetId },
  };
}

describe('LogStore', () => {
  const tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-log-store-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('UT-M4-01 empty store returns zero bounds and undefined entries, and load handles missing file', async () => {
    const dir = await createTempDir();
    const store = new LogStore(dir);

    expect(store.lastOffset()).toBe(0);
    expect(store.lastTerm()).toBe(0);
    expect(store.termAt(0)).toBe(0);
    expect(store.termAt(1)).toBe(0);
    expect(store.get(0)).toBeUndefined();
    expect(store.get(1)).toBeUndefined();
    expect(store.slice(1)).toEqual([]);

    await store.load();
    await store.append([]);

    expect(store.lastOffset()).toBe(0);
    expect(store.lastTerm()).toBe(0);
    expect(store.termAt(0)).toBe(0);
    expect(store.get(1)).toBeUndefined();
  });

  it('UT-M4-01 append single and batch entries, query with get/termAt/slice, and reload in a new LogStore', async () => {
    const dir = await createTempDir();
    const store = new LogStore(dir);
    await store.load();

    const e1 = makeEntry(1, 1);
    const e2 = makeEntry(2, 1);
    const e3 = makeEntry(3, 2);
    const e4 = makeEntry(4, 2);
    await store.append([e1]);
    await store.append([e2, e3, e4]);

    expect(store.lastOffset()).toBe(4);
    expect(store.lastTerm()).toBe(2);
    expect(store.termAt(0)).toBe(0);
    expect(store.termAt(1)).toBe(1);
    expect(store.termAt(2)).toBe(1);
    expect(store.termAt(3)).toBe(2);
    expect(store.termAt(4)).toBe(2);
    expect(store.termAt(5)).toBe(0);
    expect(store.get(1)).toEqual(e1);
    expect(store.get(2)).toEqual(e2);
    expect(store.get(3)).toEqual(e3);
    expect(store.get(4)).toEqual(e4);
    expect(store.get(5)).toBeUndefined();

    expect(store.slice(2)).toEqual([e2, e3, e4]);
    expect(store.slice(2, 4)).toEqual([e2, e3, e4]);
    expect(store.slice(1, 2)).toEqual([e1, e2]);
    expect(store.slice(2, 2)).toEqual([e2]);
    expect(store.slice(3, 2)).toEqual([]);
    expect(store.slice(0, 2)).toEqual([e1, e2]);
    expect(store.slice(2, 0)).toEqual([]);
    expect(store.slice(2, 10)).toEqual([e2, e3, e4]);
    expect(store.slice(5)).toEqual([]);

    const reloaded = new LogStore(dir);
    await reloaded.load();
    expect(reloaded.lastOffset()).toBe(4);
    expect(reloaded.lastTerm()).toBe(2);
    expect(reloaded.slice(1)).toEqual([e1, e2, e3, e4]);
  });

  it('UT-M4-01 crash recovery discards trailing truncated line and supports subsequent append', async () => {
    const dir = await createTempDir();
    const logPath = path.join(dir, 'log.jsonl');
    const e1 = makeEntry(1, 1);
    const e2 = makeEntry(2, 1);
    await fs.writeFile(
      logPath,
      `${JSON.stringify(e1)}\n${JSON.stringify(e2)}\n{"offset":3,"term":2,"type":"CastVo`,
      'utf8',
    );

    const store = new LogStore(dir);
    await store.load();
    expect(store.lastOffset()).toBe(2);
    expect(store.lastTerm()).toBe(1);
    expect(store.slice(1)).toEqual([e1, e2]);

    const e3 = makeEntry(3, 2);
    await store.append([e3]);

    const reloaded = new LogStore(dir);
    await reloaded.load();
    expect(reloaded.lastOffset()).toBe(3);
    expect(reloaded.slice(1)).toEqual([e1, e2, e3]);
  });

  it('UT-M4-01 crash recovery on corrupt first line leaves an empty clean log', async () => {
    const dir = await createTempDir();
    await fs.writeFile(path.join(dir, 'log.jsonl'), '{"offset":1,"term":', 'utf8');

    const store = new LogStore(dir);
    await store.load();
    expect(store.lastOffset()).toBe(0);

    const e1 = makeEntry(1, 1);
    await store.append([e1]);

    const reloaded = new LogStore(dir);
    await reloaded.load();
    expect(reloaded.slice(1)).toEqual([e1]);
  });

  it('UT-M4-01 load throws on mid-file corrupt JSON or non-sequential offsets', async () => {
    const dir = await createTempDir();
    const logPath = path.join(dir, 'log.jsonl');
    const e1 = makeEntry(1, 1);
    const e2 = makeEntry(2, 1);

    await fs.writeFile(logPath, `${JSON.stringify(e1)}\n{corrupt\n${JSON.stringify(e2)}\n`, 'utf8');
    const store = new LogStore(dir);
    await expect(store.load()).rejects.toThrow(/Corrupt JSON/);

    await fs.writeFile(logPath, `${JSON.stringify(e1)}\n${JSON.stringify(makeEntry(3, 1))}\n`, 'utf8');
    await expect(store.load()).rejects.toThrow(/Non-sequential log offset/);
  });

  it('UT-M4-01 load repairs valid last line missing trailing newline so subsequent append and reload succeed', async () => {
    const dir = await createTempDir();
    const logPath = path.join(dir, 'log.jsonl');
    const e1 = makeEntry(1, 1);
    const e2 = makeEntry(2, 1);

    await fs.writeFile(logPath, JSON.stringify(e1), 'utf8');

    const store = new LogStore(dir);
    await store.load();
    expect(store.slice(1)).toEqual([e1]);
    expect((await fs.readFile(logPath, 'utf8')).endsWith('\n')).toBe(true);

    await store.append([e2]);

    const reloaded = new LogStore(dir);
    await reloaded.load();
    expect(reloaded.slice(1)).toEqual([e1, e2]);
  });

  it('UT-M4-01 load throws Corrupt JSON when corrupt last line ends with trailing newline', async () => {
    const dir = await createTempDir();
    const logPath = path.join(dir, 'log.jsonl');
    const e1 = makeEntry(1, 1);

    await fs.writeFile(logPath, `${JSON.stringify(e1)}\n{corrupt}\n`, 'utf8');

    const store = new LogStore(dir);
    await expect(store.load()).rejects.toThrow(/Corrupt JSON/);
  });

  it('UT-M4-01 truncateFrom in middle, full wipe at 1, and no-op above lastOffset persist across reload', async () => {
    const dir = await createTempDir();
    const store = new LogStore(dir);
    await store.load();
    await store.append([makeEntry(1, 1), makeEntry(2, 1), makeEntry(3, 2)]);

    await store.truncateFrom(4);
    expect(store.lastOffset()).toBe(3);

    await store.truncateFrom(2);
    expect(store.lastOffset()).toBe(1);
    expect(store.lastTerm()).toBe(1);
    expect(store.get(2)).toBeUndefined();
    expect(store.termAt(2)).toBe(0);

    const reloadedMid = new LogStore(dir);
    await reloadedMid.load();
    expect(reloadedMid.lastOffset()).toBe(1);
    expect(reloadedMid.get(1)).toEqual(makeEntry(1, 1));

    await reloadedMid.truncateFrom(1);
    expect(reloadedMid.lastOffset()).toBe(0);
    expect(reloadedMid.lastTerm()).toBe(0);
    expect(reloadedMid.get(1)).toBeUndefined();

    const reloadedEmpty = new LogStore(dir);
    await reloadedEmpty.load();
    expect(reloadedEmpty.lastOffset()).toBe(0);
    expect(reloadedEmpty.slice(1)).toEqual([]);
  });

  it('UT-M4-01 rejects non-sequential offset or invalid term on append and invalid offset on truncateFrom', async () => {
    const dir = await createTempDir();
    const store = new LogStore(dir);
    await store.load();

    await expect(store.append([makeEntry(2, 1)])).rejects.toThrow(/Non-sequential/);
    await expect(store.append([makeEntry(1, -1)])).rejects.toThrow(/Invalid log term/);
    await expect(store.truncateFrom(0)).rejects.toThrow(/Invalid truncate offset/);
    await expect(store.truncateFrom(-1)).rejects.toThrow(/Invalid truncate offset/);
  });

  it('UT-M4-01 mock FsOps verifies fh.sync before memory update on append and tmp->sync->rename->fsyncDir on truncateFrom', async () => {
    const calls: string[] = [];
    const files = new Map<string, string>();
    const dataDir = '/mock/data';
    let store!: LogStore;

    const mockFs: FsOps = {
      async mkdir(dirPath) {
        calls.push(`mkdir:${dirPath}`);
      },
      async readFile(filePath) {
        calls.push(`readFile:${filePath}`);
        const content = files.get(filePath);
        if (content === undefined) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return content;
      },
      async open(filePath, flags): Promise<FsFileHandle> {
        calls.push(`open:${path.basename(filePath)}:${flags}`);
        return {
          async writeFile(data) {
            calls.push(`writeFile:${path.basename(filePath)}`);
            const prev = flags === 'a' ? (files.get(filePath) ?? '') : '';
            files.set(filePath, prev + data);
          },
          async sync() {
            calls.push(`sync:${path.basename(filePath)}:lastOffset=${store.lastOffset()}`);
          },
          async close() {
            calls.push(`close:${path.basename(filePath)}:lastOffset=${store.lastOffset()}`);
          },
        };
      },
      async rename(oldPath, newPath) {
        calls.push(`rename:${path.basename(oldPath)}->${path.basename(newPath)}:lastOffset=${store.lastOffset()}`);
        files.set(newPath, files.get(oldPath) ?? '');
        files.delete(oldPath);
      },
      async fsyncDir(dirPath) {
        calls.push(`fsyncDir:${dirPath}:lastOffset=${store.lastOffset()}`);
      },
    };

    store = new LogStore(dataDir, mockFs);
    await store.load();
    calls.length = 0;

    await store.append([makeEntry(1, 1), makeEntry(2, 1)]);
    expect(calls).toEqual([
      `mkdir:${dataDir}`,
      'open:log.jsonl:a',
      'writeFile:log.jsonl',
      'sync:log.jsonl:lastOffset=0',
      'close:log.jsonl:lastOffset=0',
      `fsyncDir:${dataDir}:lastOffset=0`,
    ]);
    expect(store.lastOffset()).toBe(2);

    calls.length = 0;
    await store.truncateFrom(2);
    expect(calls).toEqual([
      `mkdir:${dataDir}`,
      'open:log.jsonl.tmp:w',
      'writeFile:log.jsonl.tmp',
      'sync:log.jsonl.tmp:lastOffset=2',
      'close:log.jsonl.tmp:lastOffset=2',
      'rename:log.jsonl.tmp->log.jsonl:lastOffset=2',
      `fsyncDir:${dataDir}:lastOffset=2`,
    ]);
    expect(store.lastOffset()).toBe(1);
  });

  it('UT-M4-01 append leaves memory unchanged and closes handle if fh.sync fails', async () => {
    let closed = false;
    const mockFs: FsOps = {
      async mkdir() {},
      async readFile() {
        return '';
      },
      async open(_filePath, flags): Promise<FsFileHandle> {
        return {
          async writeFile() {},
          async sync() {
            if (flags === 'a') {
              throw new Error('disk full');
            }
          },
          async close() {
            closed = true;
          },
        };
      },
      async rename() {},
      async fsyncDir() {},
    };

    const store = new LogStore('/mock/data', mockFs);
    await expect(store.append([makeEntry(1, 1)])).rejects.toThrow('disk full');
    expect(closed).toBe(true);
    expect(store.lastOffset()).toBe(0);
  });

  it('UT-M4-01 concurrent append calls are serialized so second sees updated offset and rejects cleanly', async () => {
    const dir = await createTempDir();
    let syncCount = 0;
    let markFirstSyncEntered!: () => void;
    const firstSyncEntered = new Promise<void>((resolve) => {
      markFirstSyncEntered = resolve;
    });
    let releaseFirstSync!: () => void;
    const firstSyncGate = new Promise<void>((resolve) => {
      releaseFirstSync = resolve;
    });

    const wrappedFs: FsOps = {
      ...defaultFsOps,
      async open(filePath, flags) {
        const fh = await defaultFsOps.open(filePath, flags);
        return {
          writeFile: (data, enc) => fh.writeFile(data, enc),
          async sync() {
            syncCount++;
            if (syncCount === 1) {
              markFirstSyncEntered();
              await firstSyncGate;
            }
            await fh.sync();
          },
          close: () => fh.close(),
        };
      },
    };

    const store = new LogStore(dir, wrappedFs);
    await store.load();

    const e1 = makeEntry(1, 1);
    const settledPromise = Promise.allSettled([store.append([e1]), store.append([e1])]);

    await firstSyncEntered;
    expect(store.lastOffset()).toBe(0);
    releaseFirstSync();

    const [first, second] = await settledPromise;
    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    if (second.status === 'rejected') {
      expect((second.reason as Error).message).toMatch(/Non-sequential log offset/);
    }

    const reloaded = new LogStore(dir);
    await reloaded.load();
    expect(reloaded.slice(1)).toEqual([e1]);
  });

  it('UT-M4-01 concurrent truncateFrom and append are serialized so append runs after rename finishes', async () => {
    const dir = await createTempDir();
    const events: string[] = [];
    let markRenameEntered!: () => void;
    const renameEntered = new Promise<void>((resolve) => {
      markRenameEntered = resolve;
    });
    let releaseRename!: () => void;
    const renameGate = new Promise<void>((resolve) => {
      releaseRename = resolve;
    });

    const wrappedFs: FsOps = {
      ...defaultFsOps,
      async open(filePath, flags) {
        events.push(`open:${path.basename(filePath)}:${flags}`);
        return defaultFsOps.open(filePath, flags);
      },
      async rename(oldPath, newPath) {
        events.push(`rename:start:${path.basename(oldPath)}->${path.basename(newPath)}`);
        markRenameEntered();
        await renameGate;
        await defaultFsOps.rename(oldPath, newPath);
        events.push(`rename:end:${path.basename(oldPath)}->${path.basename(newPath)}`);
      },
    };

    const store = new LogStore(dir, wrappedFs);
    await store.load();
    const e1 = makeEntry(1, 1);
    const e2Old = makeEntry(2, 1, 'old-p2');
    const e3Old = makeEntry(3, 1, 'old-p3');
    await store.append([e1, e2Old, e3Old]);
    events.length = 0;

    const e2New = makeEntry(2, 2, 'new-p2');
    const concurrent = Promise.all([store.truncateFrom(2), store.append([e2New])]);

    await renameEntered;
    expect(events).not.toContain('open:log.jsonl:a');
    releaseRename();
    await concurrent;

    const renameEndIdx = events.indexOf('rename:end:log.jsonl.tmp->log.jsonl');
    const appendOpenIdx = events.indexOf('open:log.jsonl:a');
    expect(renameEndIdx).toBeGreaterThanOrEqual(0);
    expect(appendOpenIdx).toBeGreaterThan(renameEndIdx);

    expect(store.slice(1)).toEqual([e1, e2New]);
    const reloaded = new LogStore(dir);
    await reloaded.load();
    expect(reloaded.slice(1)).toEqual([e1, e2New]);
  });

  it('UT-M4-01 mid-append sync failure reconciles disk so retry append and fresh load succeed cleanly', async () => {
    const dir = await createTempDir();
    let failNextAppendSync = true;

    const wrappedFs: FsOps = {
      ...defaultFsOps,
      async open(filePath, flags) {
        const fh = await defaultFsOps.open(filePath, flags);
        return {
          writeFile: (data, enc) => fh.writeFile(data, enc),
          async sync() {
            if (failNextAppendSync && flags === 'a') {
              failNextAppendSync = false;
              throw new Error('simulated mid-append sync failure');
            }
            await fh.sync();
          },
          close: () => fh.close(),
        };
      },
    };

    const store = new LogStore(dir, wrappedFs);
    await store.load();

    const e1 = makeEntry(1, 1);
    await expect(store.append([e1])).rejects.toThrow('simulated mid-append sync failure');
    expect(store.lastOffset()).toBe(0);

    const beforeRetry = new LogStore(dir);
    await beforeRetry.load();
    expect(beforeRetry.slice(1)).toEqual([]);

    await store.append([e1]);
    expect(store.lastOffset()).toBe(1);

    const reloaded = new LogStore(dir);
    await reloaded.load();
    expect(reloaded.slice(1)).toEqual([e1]);
  });

  it('UT-M4-01 initial append creating log.jsonl calls fsyncDir on dataDir once', async () => {
    const dir = await createTempDir();
    const fsyncDirCalls: string[] = [];

    const spyFs: FsOps = {
      ...defaultFsOps,
      async fsyncDir(dirPath) {
        fsyncDirCalls.push(dirPath);
        await defaultFsOps.fsyncDir(dirPath);
      },
    };

    const store = new LogStore(dir, spyFs);
    await store.load();
    expect(fsyncDirCalls).toEqual([]);

    await store.append([makeEntry(1, 1)]);
    expect(fsyncDirCalls).toEqual([dir]);

    await store.append([makeEntry(2, 1)]);
    expect(fsyncDirCalls).toEqual([dir]);
  });

  it('UT-M4-01 double failure in append throws AggregateError and blocks mutations until clean load()', async () => {
    const dir = await createTempDir();
    let failWrites = false;

    const wrappedFs: FsOps = {
      ...defaultFsOps,
      async open(filePath, flags) {
        const fh = await defaultFsOps.open(filePath, flags);
        return {
          async writeFile(data, enc) {
            if (failWrites && flags === 'a') {
              throw new Error('append write failed');
            }
            await fh.writeFile(data, enc);
          },
          async sync() {
            if (failWrites && flags === 'w') {
              throw new Error('recovery sync failed');
            }
            await fh.sync();
          },
          close: () => fh.close(),
        };
      },
    };

    const store = new LogStore(dir, wrappedFs);
    await store.load();
    const e1 = makeEntry(1, 1);
    await store.append([e1]);

    failWrites = true;
    const e2 = makeEntry(2, 1);
    let caught: unknown;
    try {
      await store.append([e2]);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AggregateError);
    const agg = caught as AggregateError;
    expect(agg.message).toContain('LogStore append and disk reconciliation both failed');
    expect(agg.errors).toHaveLength(2);
    expect((agg.errors[0] as Error).message).toBe('append write failed');
    expect((agg.errors[1] as Error).message).toBe('recovery sync failed');

    expect(store.lastOffset()).toBe(1);

    failWrites = false;
    await expect(store.append([e2])).rejects.toThrow('LogStore is in a corrupted state; reload before mutating');
    await expect(store.append([])).rejects.toThrow('LogStore is in a corrupted state; reload before mutating');
    await expect(store.truncateFrom(1)).rejects.toThrow('LogStore is in a corrupted state; reload before mutating');

    await store.load();
    expect(store.lastOffset()).toBe(1);
    await store.append([e2]);
    expect(store.lastOffset()).toBe(2);
    await store.truncateFrom(2);
    expect(store.lastOffset()).toBe(1);
  });

  it('UT-M4-01 defensive cloning isolates internal entries from input and returned payload mutations', async () => {
    const dir = await createTempDir();
    const store = new LogStore(dir);
    await store.load();

    const input = makeEntry(1, 1, 'initial-target');
    await store.append([input]);
    (input.payload as { targetId: string }).targetId = 'mutated-input';
    input.term = 99;

    const fromGet = store.get(1) as LogEntry<'CastVote'>;
    expect(fromGet.term).toBe(1);
    expect(fromGet.payload.targetId).toBe('initial-target');
    fromGet.payload.targetId = 'mutated-get';

    const fromSlice = store.slice(1, 1) as LogEntry<'CastVote'>[];
    expect(fromSlice).toHaveLength(1);
    expect(fromSlice[0].payload.targetId).toBe('initial-target');
    fromSlice[0].payload.targetId = 'mutated-slice';

    const freshGet = store.get(1) as LogEntry<'CastVote'>;
    expect(freshGet.payload.targetId).toBe('initial-target');
    expect((store.slice(1, 1)[0] as LogEntry<'CastVote'>).payload.targetId).toBe('initial-target');
  });
});
