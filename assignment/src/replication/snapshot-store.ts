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
  /**
   * Custom hash verifier used by both `save()` and `load()`.
   * Callers using custom hash algorithms must inject `verifyHash` so `save` and `load` agree.
   */
  verifyHash?: (state: unknown, hash: string) => boolean;
}

const WIN_IGNORED_FSYNC_DIR_CODES = new Set(['EISDIR', 'EPERM', 'EINVAL', 'EBADF']);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareCanonicalKeys(a: unknown, b: unknown): number {
  if (typeof a === 'string' && typeof b === 'string') {
    return compareStrings(a, b);
  }
  return compareStrings(canonicalJson(a), canonicalJson(b));
}

function isOmittedProperty(value: unknown): boolean {
  return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

/**
 * Serializes any JSON-compatible value (plus Map and Set) into a deterministic
 * canonical JSON string with lexicographically sorted object keys and Map entries.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') {
    return JSON.stringify(value.toString());
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'null' : JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  if (value instanceof Map) {
    const entries = Array.from(value.entries()).sort(([ka], [kb]) => compareCanonicalKeys(ka, kb));
    return '[' + entries.map(([k, v]) => `[${canonicalJson(k)},${canonicalJson(v)}]`).join(',') + ']';
  }
  if (value instanceof Set) {
    const items = Array.from(value, (item) => canonicalJson(item)).sort(compareStrings);
    return '[' + items.join(',') + ']';
  }
  const obj = value as Record<string, unknown> & { toJSON?: () => unknown };
  if (typeof obj.toJSON === 'function') {
    return canonicalJson(obj.toJSON());
  }
  const keys = Object.keys(obj)
    .filter((k) => !isOmittedProperty(obj[k]))
    .sort(compareStrings);
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',') + '}';
}

/** Computes SHA-256 hex digest of `canonicalJson(state)`. */
export function computeStateHash(state: unknown): string {
  return crypto.createHash('sha256').update(canonicalJson(state)).digest('hex');
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidSnapshotData(value: unknown): value is SnapshotData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    isNonNegativeInt(record.lastIncludedOffset) &&
    isNonNegativeInt(record.lastIncludedTerm) &&
    isNonEmptyString(record.stateHash) &&
    'state' in record &&
    record.state !== undefined
  );
}

/** Ensures `value` is plain JSON-compatible data without cycles or lossy runtime types. */
export function assertJsonSerializableState(value: unknown, seen: Set<object> = new Set()): void {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid snapshot state: non-finite number is not JSON-serializable');
    return;
  }
  if (typeof value !== 'object') throw new Error(`Invalid snapshot state: ${typeof value} is not JSON-serializable`);
  if (seen.has(value)) throw new Error('Invalid snapshot state: circular reference is not JSON-serializable');
  if (value instanceof Map || value instanceof Set || value instanceof Date) {
    throw new Error(`Invalid snapshot state: ${value.constructor.name} is not JSON-serializable`);
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    throw new Error('Invalid snapshot state: object with toJSON() is not JSON-serializable');
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
    const name = (value as { constructor?: { name?: string } }).constructor?.name || 'non-plain object';
    throw new Error(`Invalid snapshot state: ${name} is not JSON-serializable`);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) assertJsonSerializableState(value[i], seen);
    } else {
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (record[key] !== undefined) assertJsonSerializableState(record[key], seen);
      }
    }
  } finally {
    seen.delete(value);
  }
}

function validateSnapshotForSave(snapshot: SnapshotData): void {
  if (!isNonNegativeInt(snapshot.lastIncludedOffset)) throw new Error(`Invalid snapshot lastIncludedOffset: ${String(snapshot.lastIncludedOffset)}`);
  if (!isNonNegativeInt(snapshot.lastIncludedTerm)) throw new Error(`Invalid snapshot lastIncludedTerm: ${String(snapshot.lastIncludedTerm)}`);
  if (!isNonEmptyString(snapshot.stateHash)) throw new Error('Invalid snapshot stateHash: must be a non-empty string');
  if (snapshot.state === undefined) throw new Error('Invalid snapshot state: must not be undefined');
  assertJsonSerializableState(snapshot.state);
}

async function fsyncDirectoryReal(dirPath: string): Promise<void> {
  let dh: fsPromises.FileHandle | undefined;
  try {
    dh = await fsPromises.open(dirPath, 'r');
    await dh.sync();
  } catch (err: unknown) {
    const code = getErrnoCode(err);
    if (process.platform === 'win32' && code !== undefined && WIN_IGNORED_FSYNC_DIR_CODES.has(code)) {
      return;
    }
    throw err;
  } finally {
    if (dh !== undefined) {
      await dh.close().catch(() => undefined);
    }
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
  private readonly verifyHash: (state: unknown, hash: string) => boolean;
  private opChain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string, deps?: SnapshotStoreDeps) {
    this.snapshotPath = path.join(dataDir, 'snapshot.json');
    this.tmpPath = path.join(dataDir, 'snapshot.json.tmp');
    this.fs = deps?.fs ?? createRealSnapshotFsOps();
    this.verifyHash = deps?.verifyHash ?? ((state, hash) => computeStateHash(state) === hash);
  }

  private runSerialized<T>(op: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(op, op);
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Validates `snapshot` (including `verifyHash(state, stateHash)`), then atomically writes and
   * fsyncs it to `snapshot.json` via `snapshot.json.tmp`. Callers using custom hash algorithms
   * must inject `SnapshotStoreDeps.verifyHash` so `save()` and `load()` agree.
   */
  async save(snapshot: SnapshotData): Promise<void> {
    return this.runSerialized(async () => {
      validateSnapshotForSave(snapshot);
      if (!this.verifyHash(snapshot.state, snapshot.stateHash)) {
        throw new Error('Invalid snapshot stateHash: does not match computed hash');
      }
      if (this.fs.mkdir) {
        await this.fs.mkdir(this.dataDir, { recursive: true });
      }
      const payload = canonicalJson(snapshot);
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
        return null;
      }

      if (!isValidSnapshotData(parsed)) {
        return null;
      }
      if (!this.verifyHash(parsed.state, parsed.stateHash)) {
        return null;
      }

      return {
        lastIncludedOffset: parsed.lastIncludedOffset,
        lastIncludedTerm: parsed.lastIncludedTerm,
        state: parsed.state,
        stateHash: parsed.stateHash,
      };
    });
  }
}
