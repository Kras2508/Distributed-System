import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';

export interface MetaState {
  currentTerm: number;
  votedFor: number | null;
  commitOffset: number;
}

export interface MetaFileHandle {
  writeFile(data: string, encoding: BufferEncoding): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface FsOps {
  mkdir(dir: string, options: { recursive: true }): Promise<string | undefined>;
  readFile(filePath: string, encoding: BufferEncoding): Promise<string>;
  open(filePath: string, flags: string): Promise<MetaFileHandle>;
  rename(oldPath: string, newPath: string): Promise<void>;
  fsyncDir(dir: string): Promise<void>;
}

const WIN32_IGNORED_FSYNC_DIR_CODES = new Set(['EISDIR', 'EPERM', 'EINVAL', 'EBADF']);

export const defaultFsOps: FsOps = {
  mkdir: (dir, options) => fsPromises.mkdir(dir, options),
  readFile: (filePath, encoding) => fsPromises.readFile(filePath, encoding),
  open: (filePath, flags) => fsPromises.open(filePath, flags),
  rename: (oldPath, newPath) => fsPromises.rename(oldPath, newPath),
  async fsyncDir(dir: string): Promise<void> {
    let fh: fsPromises.FileHandle | undefined;
    try {
      fh = await fsPromises.open(dir, 'r');
      await fh.sync();
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (process.platform === 'win32' && code !== undefined && WIN32_IGNORED_FSYNC_DIR_CODES.has(code)) {
        return;
      }
      throw err;
    } finally {
      if (fh) {
        await fh.close().catch(() => undefined);
      }
    }
  },
};

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function validateMetaState(raw: unknown): MetaState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Invalid meta.json: expected a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (!isNonNegInt(obj.currentTerm)) {
    throw new Error(`Invalid meta.json: currentTerm must be a non-negative integer, got ${String(obj.currentTerm)}`);
  }
  if (obj.votedFor !== null && (typeof obj.votedFor !== 'number' || !Number.isInteger(obj.votedFor))) {
    throw new Error(`Invalid meta.json: votedFor must be null or an integer, got ${String(obj.votedFor)}`);
  }
  if (!isNonNegInt(obj.commitOffset)) {
    throw new Error(`Invalid meta.json: commitOffset must be a non-negative integer, got ${String(obj.commitOffset)}`);
  }
  return {
    currentTerm: obj.currentTerm,
    votedFor: obj.votedFor,
    commitOffset: obj.commitOffset,
  };
}

/**
 * Durable storage for Raft node metadata (`currentTerm`, `votedFor`, `commitOffset`)
 * using atomic temp-file write + fsync + rename + directory fsync.
 */
export class MetaStore {
  public currentTerm = 0;
  public votedFor: number | null = null;
  public commitOffset = 0;

  private lastPersistedTerm = 0;
  private saveChain: Promise<void> = Promise.resolve();
  private readonly metaPath: string;
  private readonly tmpPath: string;

  constructor(
    private readonly dataDir: string,
    private readonly fs: FsOps = defaultFsOps,
  ) {
    this.metaPath = path.join(dataDir, 'meta.json');
    this.tmpPath = path.join(dataDir, 'meta.json.tmp');
  }

  /**
   * Ensures `dataDir` exists and loads `meta.json` (ignoring any leftover `.tmp` file).
   * Initializes defaults `{ currentTerm: 0, votedFor: null, commitOffset: 0 }` on ENOENT.
   */
  async load(): Promise<MetaState> {
    await this.fs.mkdir(this.dataDir, { recursive: true });
    let rawText: string;
    try {
      rawText = await this.fs.readFile(this.metaPath, 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        this.applyState({ currentTerm: 0, votedFor: null, commitOffset: 0 });
        return this.get();
      }
      throw err;
    }

    const parsed: unknown = JSON.parse(rawText);
    const validated = validateMetaState(parsed);
    this.applyState(validated);
    return this.get();
  }

  /**
   * Returns a shallow copy of the current metadata state.
   */
  get(): MetaState {
    return {
      currentTerm: this.currentTerm,
      votedFor: this.votedFor,
      commitOffset: this.commitOffset,
    };
  }

  /**
   * Atomically persists metadata to disk. Serializes concurrent calls and enforces
   * that `currentTerm` never decreases relative to `lastPersistedTerm`.
   */
  save(next?: Partial<MetaState>): Promise<MetaState> {
    const run = this.saveChain.then(() => this.persist(next));
    // Keep saveChain settled so a rejected save does not block subsequent saves.
    this.saveChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private applyState(state: MetaState): void {
    this.currentTerm = state.currentTerm;
    this.votedFor = state.votedFor;
    this.commitOffset = state.commitOffset;
    this.lastPersistedTerm = state.currentTerm;
  }

  private async persist(next?: Partial<MetaState>): Promise<MetaState> {
    const candidate = validateMetaState({
      currentTerm: next?.currentTerm ?? this.currentTerm,
      votedFor: next?.votedFor !== undefined ? next.votedFor : this.votedFor,
      commitOffset: next?.commitOffset ?? this.commitOffset,
    });

    if (candidate.currentTerm < this.lastPersistedTerm) {
      throw new Error(
        `currentTerm cannot decrease: attempted ${candidate.currentTerm} < persisted ${this.lastPersistedTerm}`,
      );
    }

    const payload = JSON.stringify(candidate);
    const fh = await this.fs.open(this.tmpPath, 'w');
    try {
      await fh.writeFile(payload, 'utf8');
      await fh.sync();
    } catch (err) {
      await fh.close().catch(() => undefined);
      throw err;
    }
    await fh.close();
    await this.fs.rename(this.tmpPath, this.metaPath);
    await this.fs.fsyncDir(this.dataDir);

    this.applyState(candidate);
    return this.get();
  }
}
