import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { defaultFsOps, MetaStore, type FsOps, type MetaFileHandle } from '../../../src/cluster/meta-store';

describe('UT-M3-03 MetaStore', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wolfnet-meta-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('UT-M3-03-01 missing meta.json defaults to {0, null, 0}, creates nested dir, and persists across reload', async () => {
    const root = await makeTempDir();
    const dataDir = path.join(root, 'nested', 'node-1');

    const store1 = new MetaStore(dataDir);
    const initial = await store1.load();
    expect(initial).toEqual({ currentTerm: 0, votedFor: null, commitOffset: 0 });
    expect(store1.get()).toEqual({ currentTerm: 0, votedFor: null, commitOffset: 0 });

    await store1.save({ currentTerm: 3, votedFor: 2, commitOffset: 14 });
    expect(store1.currentTerm).toBe(3);
    expect(store1.votedFor).toBe(2);
    expect(store1.commitOffset).toBe(14);

    const store2 = new MetaStore(dataDir);
    const reloaded = await store2.load();
    expect(reloaded).toEqual({ currentTerm: 3, votedFor: 2, commitOffset: 14 });
  });

  it('UT-M3-03-02 ignores leftover meta.json.tmp on load (both with and without meta.json)', async () => {
    const dir = await makeTempDir();
    await fs.writeFile(path.join(dir, 'meta.json.tmp'), '{"currentTerm":99,"votedFor":5,"commitOffset":999}', 'utf8');

    const store1 = new MetaStore(dir);
    expect(await store1.load()).toEqual({ currentTerm: 0, votedFor: null, commitOffset: 0 });

    await store1.save({ currentTerm: 2, votedFor: 1, commitOffset: 7 });
    await fs.writeFile(path.join(dir, 'meta.json.tmp'), '{corrupt-partial-write', 'utf8');

    const store2 = new MetaStore(dir);
    expect(await store2.load()).toEqual({ currentTerm: 2, votedFor: 1, commitOffset: 7 });
  });

  it('UT-M3-03-03 rejects invalid meta.json payloads on load', async () => {
    const dir = await makeTempDir();
    const cases = [
      '[]',
      '{"currentTerm":-1,"votedFor":null,"commitOffset":0}',
      '{"currentTerm":1,"votedFor":"node-1","commitOffset":0}',
      '{"currentTerm":1,"votedFor":1,"commitOffset":1.5}',
    ];

    for (const payload of cases) {
      await fs.writeFile(path.join(dir, 'meta.json'), payload, 'utf8');
      const store = new MetaStore(dir);
      await expect(store.load()).rejects.toThrow(/Invalid meta\.json/);
    }
  });

  it('UT-M3-03-04 decreasing or invalid save throws and leaves getters and persisted state unchanged', async () => {
    const dir = await makeTempDir();
    const store = new MetaStore(dir);
    await store.load();
    await store.save({ currentTerm: 5, votedFor: 4, commitOffset: 20 });

    await expect(store.save({ currentTerm: 4, votedFor: 2 })).rejects.toThrow(/cannot decrease/);
    expect(store.currentTerm).toBe(5);
    expect(store.votedFor).toBe(4);
    expect(store.commitOffset).toBe(20);
    expect(store.get()).toEqual({ currentTerm: 5, votedFor: 4, commitOffset: 20 });

    await expect(store.save({ currentTerm: 3 })).rejects.toThrow(/cannot decrease/);
    await expect(store.save({ commitOffset: -1 })).rejects.toThrow(/Invalid meta\.json/);
    expect(store.currentTerm).toBe(5);
    expect(store.votedFor).toBe(4);
    expect(store.commitOffset).toBe(20);
    expect(store.get()).toEqual({ currentTerm: 5, votedFor: 4, commitOffset: 20 });

    const fresh = new MetaStore(dir);
    expect(await fresh.load()).toEqual({ currentTerm: 5, votedFor: 4, commitOffset: 20 });
  });

  it('UT-M3-03-05 mock FsOps verifies strict open(tmp) -> write -> sync -> close -> rename -> fsyncDir and save awaits sync', async () => {
    const calls: string[] = [];
    let releaseSync!: () => void;
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });
    let markSyncEntered!: () => void;
    const syncEntered = new Promise<void>((resolve) => {
      markSyncEntered = resolve;
    });
    let writtenData = '';

    const dataDir = path.join('virtual', 'node-1');
    const expectedTmp = path.join(dataDir, 'meta.json.tmp');
    const expectedTarget = path.join(dataDir, 'meta.json');

    const mockFs: FsOps = {
      async mkdir(dir) {
        calls.push(`mkdir:${dir}`);
        return undefined;
      },
      async readFile() {
        const err = new Error('ENOENT') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
      async open(filePath, flags): Promise<MetaFileHandle> {
        calls.push(`open:${filePath}:${flags}`);
        return {
          async writeFile(data) {
            writtenData = data;
            calls.push('write');
          },
          async sync() {
            calls.push('sync:start');
            markSyncEntered();
            await syncGate;
            calls.push('sync:end');
          },
          async close() {
            calls.push('close');
          },
        };
      },
      async rename(oldPath, newPath) {
        calls.push(`rename:${oldPath}->${newPath}`);
      },
      async fsyncDir(dir) {
        calls.push(`fsyncDir:${dir}`);
      },
    };

    const store = new MetaStore(dataDir, mockFs);
    await store.load();
    calls.length = 0;

    let resolved = false;
    const savePromise = store.save({ currentTerm: 2, votedFor: 3, commitOffset: 5 }).then(() => {
      resolved = true;
    });

    await syncEntered;
    expect(resolved).toBe(false);
    expect(calls).toEqual([`open:${expectedTmp}:w`, 'write', 'sync:start']);

    releaseSync();
    await savePromise;

    expect(resolved).toBe(true);
    expect(JSON.parse(writtenData)).toEqual({ currentTerm: 2, votedFor: 3, commitOffset: 5 });
    expect(calls).toEqual([
      `open:${expectedTmp}:w`,
      'write',
      'sync:start',
      'sync:end',
      'close',
      `rename:${expectedTmp}->${expectedTarget}`,
      `fsyncDir:${dataDir}`,
    ]);
  });

  it('UT-M3-03-06 failed sync closes handle without renaming and does not advance in-memory state', async () => {
    const calls: string[] = [];
    const mockFs: FsOps = {
      async mkdir() {
        return undefined;
      },
      async readFile() {
        const err = new Error('ENOENT') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
      async open(): Promise<MetaFileHandle> {
        calls.push('open');
        return {
          async writeFile() {
            calls.push('write');
          },
          async sync() {
            calls.push('sync');
            throw new Error('EIO');
          },
          async close() {
            calls.push('close');
          },
        };
      },
      async rename() {
        calls.push('rename');
      },
      async fsyncDir() {
        calls.push('fsyncDir');
      },
    };

    const store = new MetaStore('/tmp/node-1', mockFs);
    await store.load();
    await expect(store.save({ currentTerm: 4, votedFor: 2 })).rejects.toThrow('EIO');
    expect(calls).toEqual(['open', 'write', 'sync', 'close']);
    expect(store.currentTerm).toBe(0);
    expect(store.votedFor).toBeNull();
    expect(store.commitOffset).toBe(0);
    expect(store.get()).toEqual({ currentTerm: 0, votedFor: null, commitOffset: 0 });
  });

  it('UT-M3-03-07 serializes concurrent saves and recovers after a rejected save', async () => {
    const dir = await makeTempDir();
    const store = new MetaStore(dir);
    await store.load();

    const p1 = store.save({ currentTerm: 2, votedFor: 1 });
    const p2 = store.save({ currentTerm: 1 });
    const p3 = store.save({ commitOffset: 9 });

    await expect(p1).resolves.toEqual({ currentTerm: 2, votedFor: 1, commitOffset: 0 });
    await expect(p2).rejects.toThrow(/cannot decrease/);
    await expect(p3).resolves.toEqual({ currentTerm: 2, votedFor: 1, commitOffset: 9 });

    const fresh = new MetaStore(dir);
    expect(await fresh.load()).toEqual({ currentTerm: 2, votedFor: 1, commitOffset: 9 });
  });

  it('UT-M3-03-08 defaultFsOps.fsyncDir rethrows ENOENT for nonexistent directory', async () => {
    const missingDir = path.join(os.tmpdir(), `wolfnet-missing-${Date.now()}-${Math.random()}`);
    await expect(defaultFsOps.fsyncDir(missingDir)).rejects.toThrow();
  });

  it('UT-M3-03-09 fsyncDir EIO after rename updates RAM and lastPersistedTerm so term cannot regress', async () => {
    let failFsyncDir = true;
    let persistedPayload = '';
    const mockFs: FsOps = {
      async mkdir() {
        return undefined;
      },
      async readFile() {
        const err = new Error('ENOENT') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
      async open(): Promise<MetaFileHandle> {
        let buffer = '';
        return {
          async writeFile(data) {
            buffer = data;
          },
          async sync() {
            return undefined;
          },
          async close() {
            persistedPayload = buffer;
          },
        };
      },
      async rename() {
        return undefined;
      },
      async fsyncDir() {
        if (failFsyncDir) {
          const err = new Error('EIO') as NodeJS.ErrnoException;
          err.code = 'EIO';
          throw err;
        }
      },
    };

    const store = new MetaStore('/tmp/node-1', mockFs);
    await store.load();

    await expect(store.save({ currentTerm: 5, votedFor: 2, commitOffset: 3 })).rejects.toThrow('EIO');
    expect(JSON.parse(persistedPayload)).toEqual({ currentTerm: 5, votedFor: 2, commitOffset: 3 });
    expect(store.currentTerm).toBe(5);
    expect(store.votedFor).toBe(2);
    expect(store.commitOffset).toBe(3);
    expect(store.get()).toEqual({ currentTerm: 5, votedFor: 2, commitOffset: 3 });

    // lastPersistedTerm is already 5, so regressing term must be rejected.
    await expect(store.save({ currentTerm: 4, votedFor: 1 })).rejects.toThrow(/cannot decrease/);

    // Subsequent partial save preserves term 5 instead of regressing to 0.
    failFsyncDir = false;
    await expect(store.save({ votedFor: 3 })).resolves.toEqual({
      currentTerm: 5,
      votedFor: 3,
      commitOffset: 3,
    });
  });
});
