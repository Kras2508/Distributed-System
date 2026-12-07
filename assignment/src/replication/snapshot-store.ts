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
   * The game layer's state hash algorithm (`sha256(canonicalJson(GameState))`, docs/05 §5.4),
   * injected by the composition root so the algorithm has a single owner. Required for
   * non-string states; a string state is already canonical JSON and is hashed as-is.
   */
  hashState?: (state: unknown) => string;
  /** Called with the reason whenever `load()` discards `snapshot.json` (observability, CT-11). */
  onDiscard?: (reason: string) => void;
}

const WIN_IGNORED_FSYNC_DIR_CODES = new Set(['EISDIR', 'EPERM', 'EINVAL', 'EBADF']);

/** sha256 hex of an already-canonical JSON string (docs/05 §5.4: stateHash = sha256(canonicalJson)). */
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

function isValidSnapshotData(value: unknown): value is SnapshotData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return isNonNegativeInt(r.lastIncludedOffset) && isNonNegativeInt(r.lastIncludedTerm) && isNonEmptyString(r.stateHash) && 'state' in r && r.state !== undefined;
}

/** Key marking an encoded Map / Set / escaped Object in snapshot.json. */
const TAG = '__wolfType';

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
        [TAG]: 'Map',
        entries: Array.from(value.entries(), ([k, v]) => [encodeSnapshotState(k, seen), encodeSnapshotState(v, seen)]),
      };
    }
    if (value instanceof Set) {
      return { [TAG]: 'Set', values: Array.from(value.values(), (v) => encodeSnapshotState(v, seen)) };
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
    const keys = Object.keys(record).filter((key) => record[key] !== undefined);
    if (keys.includes(TAG)) {
      // Escape a plain object that itself has a `__wolfType` key so it can never be read back as a tag.
      return { [TAG]: 'Object', entries: keys.map((key) => [key, encodeSnapshotState(record[key], seen)]) };
    }
    const out: Record<string, unknown> = {};
    for (const key of keys) out[key] = encodeSnapshotState(record[key], seen);
    return out;
  } finally {
    seen.delete(value);
  }
}

const isPairList = (v: unknown): v is [unknown, unknown][] =>
  Array.isArray(v) && v.every((e) => Array.isArray(e) && e.length === 2);

/**
 * Inverse of encodeSnapshotState. Every object written with a `__wolfType` key is a tag (plain
 * objects owning that key are escaped as `Object`), so tags are unambiguous. A malformed tag is
 * kept as a plain object; its hash then mismatches and load() discards the snapshot.
 */
function decodeSnapshotState(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => decodeSnapshotState(item));
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const tag = keys.length === 2 ? record[TAG] : undefined;
    if (tag === 'Map' && isPairList(record.entries)) {
      return new Map(record.entries.map(([k, v]) => [decodeSnapshotState(k), decodeSnapshotState(v)]));
    }
    if (tag === 'Set' && Array.isArray(record.values)) {
      return new Set(record.values.map((v) => decodeSnapshotState(v)));
    }
    if (tag === 'Object' && isPairList(record.entries) && record.entries.every(([k]) => typeof k === 'string')) {
      return Object.fromEntries(record.entries.map(([k, v]) => [k, decodeSnapshotState(v)]));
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
  private readonly hashState?: (state: unknown) => string;
  private readonly onDiscard: (reason: string) => void;
  private opChain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string, deps?: SnapshotStoreDeps) {
    this.snapshotPath = path.join(dataDir, 'snapshot.json');
    this.tmpPath = path.join(dataDir, 'snapshot.json.tmp');
    this.fs = deps?.fs ?? createRealSnapshotFsOps();
    this.hashState = deps?.hashState;
    this.onDiscard = deps?.onDiscard ?? (() => undefined);
  }

  /** Hashes `state` with the injected game algorithm; a string state is hashed directly. */
  private digest(state: unknown): string {
    if (typeof state === 'string') return sha256Hex(state);
    if (!this.hashState) throw new Error('SnapshotStore needs deps.hashState to hash a non-string state');
    return this.hashState(state);
  }

  private runSerialized<T>(op: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(op, op);
    this.opChain = next.then(() => undefined, () => undefined);
    return next;
  }

  /**
   * Validates `snapshot` (including `stateHash === hashState(state)`), then atomically writes and
   * fsyncs it to `snapshot.json` via `snapshot.json.tmp`.
   */
  async save(snapshot: SnapshotData): Promise<void> {
    return this.runSerialized(async () => {
      const encodedState = validateSnapshotForSave(snapshot);
      if (this.digest(snapshot.state) !== snapshot.stateHash) {
        throw new Error('Invalid snapshot stateHash: does not match computed hash');
      }
      if (this.fs.mkdir) {
        await this.fs.mkdir(this.dataDir, { recursive: true });
      }
      const payload = JSON.stringify({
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
        return this.discard('snapshot.json is not valid JSON');
      }

      if (!isValidSnapshotData(parsed)) {
        return this.discard('snapshot.json has an invalid schema');
      }
      const decodedState = decodeSnapshotState(parsed.state);
      let actualHash: string;
      try {
        actualHash = this.digest(decodedState);
      } catch (err: unknown) {
        return this.discard(`cannot hash snapshot state: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (actualHash !== parsed.stateHash) {
        return this.discard('snapshot.json stateHash does not match its state');
      }

      return {
        lastIncludedOffset: parsed.lastIncludedOffset,
        lastIncludedTerm: parsed.lastIncludedTerm,
        state: decodedState,
        stateHash: parsed.stateHash,
      };
    });
  }

  private discard(reason: string): null {
    this.onDiscard(reason);
    return null;
  }
}
