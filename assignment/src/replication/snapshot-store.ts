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

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isOmittedProperty = (v: unknown): boolean =>
  v === undefined || typeof v === 'function' || typeof v === 'symbol';

/**
 * Serializes any JSON-compatible value (plus Map and Set) into a deterministic canonical JSON string.
 * Byte-identical to the game layer's `canonicalJson` (src/game/hash.ts) for every GameState value:
 * object keys sorted, Map -> `{"__type":"Map","entries":[[k,v],...]}` and
 * Set -> `{"__type":"Set","values":[...]}`, both sorted by canonical element string (docs/05).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'function' || typeof value === 'symbol') return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'null' : JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  if (value instanceof Map) {
    const entries = Array.from(value.entries(), ([k, v]) => [canonicalJson(k), canonicalJson(v)] as const);
    entries.sort(([ka], [kb]) => compareStrings(ka, kb));
    return `{"__type":"Map","entries":[${entries.map(([k, v]) => `[${k},${v}]`).join(',')}]}`;
  }
  if (value instanceof Set) {
    const items = Array.from(value, (item) => canonicalJson(item)).sort(compareStrings);
    return `{"__type":"Set","values":[${items.join(',')}]}`;
  }
  const obj = value as Record<string, unknown> & { toJSON?: () => unknown };
  if (typeof obj.toJSON === 'function') return canonicalJson(obj.toJSON());
  const keys = Object.keys(obj).filter((k) => !isOmittedProperty(obj[k])).sort(compareStrings);
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',') + '}';
}

/** Computes SHA-256 hex digest of `canonicalJson(state)`. */
export function computeStateHash(state: unknown): string {
  return crypto.createHash('sha256').update(canonicalJson(state)).digest('hex');
}

function defaultVerifyHash(state: unknown, hash: string): boolean {
  return typeof state === 'string'
    ? crypto.createHash('sha256').update(state).digest('hex') === hash
    : computeStateHash(state) === hash;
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

function isValidSnapshotData(value: unknown): value is SnapshotData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return isNonNegativeInt(r.lastIncludedOffset) && isNonNegativeInt(r.lastIncludedTerm) && isNonEmptyString(r.stateHash) && 'state' in r && r.state !== undefined;
}

function encodeSnapshotState(value: unknown, seen: Set<object> = new Set()): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid snapshot state: non-finite number is not supported');
    return value;
  }
  if (typeof value !== 'object') throw new Error(`Invalid snapshot state: ${typeof value} is not supported`);
  if (seen.has(value)) throw new Error('Invalid snapshot state: circular reference is not supported');
  seen.add(value);
  try {
    if (value instanceof Map) {
      return {
        __wolfType: 'Map',
        entries: Array.from(value.entries(), ([k, v]) => [encodeSnapshotState(k, seen), encodeSnapshotState(v, seen)]),
      };
    }
    if (value instanceof Set) {
      return { __wolfType: 'Set', values: Array.from(value.values(), (v) => encodeSnapshotState(v, seen)) };
    }
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
      throw new Error('Invalid snapshot state: object with toJSON() is not supported');
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i += 1) out.push(encodeSnapshotState(value[i], seen));
      return out;
    }
    const proto = Object.getPrototypeOf(value) as object | null;
    if (proto !== Object.prototype && proto !== null) {
      const name = (value as { constructor?: { name?: string } }).constructor?.name || 'non-plain object';
      throw new Error(`Invalid snapshot state: ${name} is not supported`);
    }
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (record[key] !== undefined) out[key] = encodeSnapshotState(record[key], seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function decodeSnapshotState(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => decodeSnapshotState(item));
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (
      keys.length === 2 &&
      record.__wolfType === 'Map' &&
      Array.isArray(record.entries) &&
      record.entries.every((e) => Array.isArray(e) && e.length === 2)
    ) {
      return new Map(record.entries.map(([k, v]) => [decodeSnapshotState(k), decodeSnapshotState(v)]));
    }
    if (keys.length === 2 && record.__wolfType === 'Set' && Array.isArray(record.values)) {
      return new Set(record.values.map((v) => decodeSnapshotState(v)));
    }
    const out: Record<string, unknown> = {};
    for (const key of keys) out[key] = decodeSnapshotState(record[key]);
    return out;
  }
  return value;
}

function validateSnapshotForSave(snapshot: SnapshotData): unknown {
  if (!isNonNegativeInt(snapshot.lastIncludedOffset)) throw new Error(`Invalid snapshot lastIncludedOffset: ${String(snapshot.lastIncludedOffset)}`);
  if (!isNonNegativeInt(snapshot.lastIncludedTerm)) throw new Error(`Invalid snapshot lastIncludedTerm: ${String(snapshot.lastIncludedTerm)}`);
  if (!isNonEmptyString(snapshot.stateHash)) throw new Error('Invalid snapshot stateHash: must be a non-empty string');
  if (snapshot.state === undefined) throw new Error('Invalid snapshot state: must not be undefined');
  return encodeSnapshotState(snapshot.state);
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
  private readonly verifyHash: (state: unknown, hash: string) => boolean;
  private opChain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string, deps?: SnapshotStoreDeps) {
    this.snapshotPath = path.join(dataDir, 'snapshot.json');
    this.tmpPath = path.join(dataDir, 'snapshot.json.tmp');
    this.fs = deps?.fs ?? createRealSnapshotFsOps();
    this.verifyHash = deps?.verifyHash ?? defaultVerifyHash;
  }

  private runSerialized<T>(op: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(op, op);
    this.opChain = next.then(() => undefined, () => undefined);
    return next;
  }

  /**
   * Validates `snapshot` (including `verifyHash(state, stateHash)`), then atomically writes and
   * fsyncs it to `snapshot.json` via `snapshot.json.tmp`. Callers using custom hash algorithms
   * must inject `SnapshotStoreDeps.verifyHash` so `save()` and `load()` agree.
   */
  async save(snapshot: SnapshotData): Promise<void> {
    return this.runSerialized(async () => {
      const encodedState = validateSnapshotForSave(snapshot);
      if (!this.verifyHash(snapshot.state, snapshot.stateHash)) {
        throw new Error('Invalid snapshot stateHash: does not match computed hash');
      }
      if (this.fs.mkdir) {
        await this.fs.mkdir(this.dataDir, { recursive: true });
      }
      const payload = canonicalJson({
        lastIncludedOffset: snapshot.lastIncludedOffset,
        lastIncludedTerm: snapshot.lastIncludedTerm,
        state: encodedState,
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
        return null;
      }

      if (!isValidSnapshotData(parsed)) {
        return null;
      }
      const decodedState = decodeSnapshotState(parsed.state);
      if (!this.verifyHash(decodedState, parsed.stateHash)) {
        return null;
      }

      return {
        lastIncludedOffset: parsed.lastIncludedOffset,
        lastIncludedTerm: parsed.lastIncludedTerm,
        state: decodedState,
        stateHash: parsed.stateHash,
      };
    });
  }
}
