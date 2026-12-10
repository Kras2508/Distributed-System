import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import type { SnapshotData, SnapshotPort } from '../shared/ports/hooks.port';

export interface SnapshotFileHandle {
  write(data: string): Promise<unknown>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface SnapshotFsOps {
  mkdir?(dirPath: string, options: { recursive: boolean }): Promise<unknown>;
  open(filePath: string, flags: string): Promise<SnapshotFileHandle>;
  rename(oldPath: string, newPath: string): Promise<void>;
  readFile(filePath: string, encoding: BufferEncoding): Promise<string>;
  fsyncDir(dirPath: string): Promise<void>;
}

export interface SnapshotStoreDeps {
  fs?: SnapshotFsOps;
  /** Called with the reason whenever `load()` discards `snapshot.json` (observability, CT-11). */
  onDiscard?: (reason: string) => void;
}

const WIN_IGNORED_FSYNC_DIR_CODES = new Set(['EISDIR', 'EPERM', 'EINVAL', 'EBADF']);

/** `stateHash = sha256(state)` over the canonical JSON string (hooks.port, docs/05 §5.4). */
function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

const isNonNegativeInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

type StringSnapshot = SnapshotData & { state: string };

function isValidSnapshotData(value: unknown): value is StringSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return isNonNegativeInt(r.lastIncludedOffset) && isNonNegativeInt(r.lastIncludedTerm) && isNonEmptyString(r.stateHash) && typeof r.state === 'string';
}

function validateSnapshotForSave(snapshot: SnapshotData): asserts snapshot is StringSnapshot {
  if (!isNonNegativeInt(snapshot.lastIncludedOffset)) throw new Error(`Invalid snapshot lastIncludedOffset: ${String(snapshot.lastIncludedOffset)}`);
  if (!isNonNegativeInt(snapshot.lastIncludedTerm)) throw new Error(`Invalid snapshot lastIncludedTerm: ${String(snapshot.lastIncludedTerm)}`);
  if (!isNonEmptyString(snapshot.stateHash)) throw new Error('Invalid snapshot stateHash: must be a non-empty string');
  if (typeof snapshot.state !== 'string') {
    throw new Error('Invalid snapshot state: must be the canonical JSON string of GameState (hooks.port)');
  }
}

async function fsyncDirectoryReal(dirPath: string): Promise<void> {
  let dh: fsPromises.FileHandle | undefined;
  try {
    dh = await fsPromises.open(dirPath, 'r');
    await dh.sync();
  } catch (err: unknown) {
    const code = getErrnoCode(err);
    if (process.platform === 'win32' && code !== undefined && WIN_IGNORED_FSYNC_DIR_CODES.has(code)) return;
    throw err;
  } finally {
    if (dh !== undefined) await dh.close().catch(() => undefined);
  }
}

function createRealSnapshotFsOps(): SnapshotFsOps {
  return {
    mkdir: (dirPath, options) => fsPromises.mkdir(dirPath, options),
    open: async (filePath, flags) => {
      const fh = await fsPromises.open(filePath, flags);
      return {
        write: (data: string) => fh.writeFile(data, 'utf8'),
        sync: () => fh.sync(),
        close: () => fh.close(),
      };
    },
    rename: (oldPath, newPath) => fsPromises.rename(oldPath, newPath),
    readFile: (filePath, encoding) => fsPromises.readFile(filePath, encoding),
    fsyncDir: fsyncDirectoryReal,
  };
}

/**
 * Atomic file-backed snapshot store (`snapshot.json`) with SHA-256 hash verification.
 */
export class SnapshotStore implements SnapshotPort {
  private readonly snapshotPath: string;
  private readonly tmpPath: string;
  private readonly fs: SnapshotFsOps;
  private readonly onDiscard: (reason: string) => void;
  private opChain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string, deps?: SnapshotStoreDeps) {
    this.snapshotPath = path.join(dataDir, 'snapshot.json');
    this.tmpPath = path.join(dataDir, 'snapshot.json.tmp');
    this.fs = deps?.fs ?? createRealSnapshotFsOps();
    this.onDiscard = deps?.onDiscard ?? (() => undefined);
  }

  private runSerialized<T>(op: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(op, op);
    this.opChain = next.then(() => undefined, () => undefined);
    return next;
  }

  /**
   * Validates `snapshot` (string `state`, `stateHash === sha256(state)`), then atomically writes and
   * fsyncs it to `snapshot.json` via `snapshot.json.tmp`.
   */
  async save(snapshot: SnapshotData): Promise<void> {
    return this.runSerialized(async () => {
      validateSnapshotForSave(snapshot);
      if (sha256Hex(snapshot.state) !== snapshot.stateHash) {
        throw new Error('Invalid snapshot stateHash: does not match computed hash');
      }
      if (this.fs.mkdir) {
        await this.fs.mkdir(this.dataDir, { recursive: true });
      }
      const payload = JSON.stringify({
        lastIncludedOffset: snapshot.lastIncludedOffset,
        lastIncludedTerm: snapshot.lastIncludedTerm,
        state: snapshot.state,
        stateHash: snapshot.stateHash,
      });
      const fh = await this.fs.open(this.tmpPath, 'w');
      let closed = false;
      try {
        await fh.write(payload);
        await fh.sync();
        await fh.close();
        closed = true;
      } finally {
        if (!closed) {
          await fh.close().catch(() => undefined);
        }
      }
      await this.fs.rename(this.tmpPath, this.snapshotPath);
      await this.fs.fsyncDir(this.dataDir);
    });
  }

  /** Loads and verifies `snapshot.json`, returning `null` if missing, corrupt, or hash-mismatched. */
  async load(): Promise<SnapshotData | null> {
    return this.runSerialized(async () => {
      let raw: string;
      try {
        raw = await this.fs.readFile(this.snapshotPath, 'utf8');
      } catch (err: unknown) {
        if (getErrnoCode(err) === 'ENOENT') {
          return null;
        }
        throw err;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return this.discard('snapshot.json is not valid JSON');
      }

      if (!isValidSnapshotData(parsed)) {
        return this.discard('snapshot.json has an invalid schema');
      }
      if (sha256Hex(parsed.state) !== parsed.stateHash) {
        return this.discard('snapshot.json stateHash does not match its state');
      }

      return {
        lastIncludedOffset: parsed.lastIncludedOffset,
        lastIncludedTerm: parsed.lastIncludedTerm,
        state: parsed.state,
        stateHash: parsed.stateHash,
      };
    });
  }

  private discard(reason: string): null {
    this.onDiscard(reason);
    return null;
  }
}
