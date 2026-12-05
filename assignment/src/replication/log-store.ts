import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import type { LogEntry } from '../shared/ports/action-log.port';

export interface FsFileHandle {
  writeFile(data: string, encoding: 'utf8'): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface FsOps {
  mkdir(dirPath: string, options: { recursive: boolean }): Promise<unknown>;
  readFile(filePath: string, encoding: 'utf8'): Promise<string>;
  open(filePath: string, flags: string): Promise<FsFileHandle>;
  rename(oldPath: string, newPath: string): Promise<void>;
  fsyncDir(dirPath: string): Promise<void>;
}

const WIN_DIR_FSYNC_IGNORED = new Set(['EISDIR', 'EPERM', 'EINVAL', 'EBADF']);

async function fsyncDirReal(dirPath: string): Promise<void> {
  let fh: fsPromises.FileHandle | undefined;
  try {
    fh = await fsPromises.open(dirPath, 'r');
    await fh.sync();
    await fh.close();
    fh = undefined;
  } catch (err: unknown) {
    if (fh) {
      await fh.close().catch(() => undefined);
    }
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (process.platform === 'win32' && code && WIN_DIR_FSYNC_IGNORED.has(code)) {
      return;
    }
    throw err;
  }
}

export const defaultFsOps: FsOps = {
  mkdir: (dirPath, options) => fsPromises.mkdir(dirPath, options),
  readFile: (filePath, encoding) => fsPromises.readFile(filePath, encoding),
  open: (filePath, flags) => fsPromises.open(filePath, flags),
  rename: (oldPath, newPath) => fsPromises.rename(oldPath, newPath),
  fsyncDir: fsyncDirReal,
};

function assertValidEntry(raw: unknown, expectedOffset: number): LogEntry {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`Invalid log entry at offset ${expectedOffset}: expected object`);
  }
  const entry = raw as Record<string, unknown>;
  if (!Number.isInteger(entry.offset) || entry.offset !== expectedOffset) {
    throw new Error(`Non-sequential log offset ${String(entry.offset)}, expected ${expectedOffset}`);
  }
  if (typeof entry.term !== 'number' || !Number.isInteger(entry.term) || entry.term < 0) {
    throw new Error(`Invalid log term ${String(entry.term)} at offset ${expectedOffset}`);
  }
  if (typeof entry.type !== 'string' || entry.type.length === 0) {
    throw new Error(`Invalid log entry type at offset ${expectedOffset}`);
  }
  return raw as LogEntry;
}

/**
 * Persistent append-only Raft log backed by `<dataDir>/log.jsonl` (1-based offsets).
 */
export class LogStore {
  private readonly logPath: string;
  private readonly tmpPath: string;
  private entries: LogEntry[] = [];
  private fileExistsOnDisk = false;
  private opChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly dataDir: string,
    private readonly fs: FsOps = defaultFsOps,
  ) {
    this.logPath = path.join(dataDir, 'log.jsonl');
    this.tmpPath = path.join(dataDir, 'log.jsonl.tmp');
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(() => fn());
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async load(): Promise<void> {
    return this.runSerialized(async () => {
      let raw: string;
      try {
        raw = await this.fs.readFile(this.logPath, 'utf8');
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
          this.entries = [];
          this.fileExistsOnDisk = false;
          return;
        }
        throw err;
      }

      const lines = raw.split(/\r?\n/);
      while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
        lines.pop();
      }

      const loaded: LogEntry[] = [];
      let hadPartialTail = false;

      for (let i = 0; i < lines.length; i++) {
        const isLast = i === lines.length - 1;
        let parsed: unknown;
        try {
          parsed = JSON.parse(lines[i]);
        } catch (err) {
          if (isLast) {
            hadPartialTail = true;
            break;
          }
          throw new Error(`Corrupt JSON in log at line ${i + 1}: ${(err as Error).message}`);
        }
        loaded.push(assertValidEntry(parsed, i + 1));
      }

      if (hadPartialTail || (loaded.length > 0 && !raw.endsWith('\n'))) {
        await this.writeEntriesAtomic(loaded);
      }
      this.entries = loaded;
      this.fileExistsOnDisk = true;
    });
  }

  async append(entries: LogEntry[]): Promise<void> {
    return this.runSerialized(async () => {
      if (entries.length === 0) return;

      let expectedOffset = this.lastOffset() + 1;
      for (const entry of entries) {
        assertValidEntry(entry, expectedOffset);
        expectedOffset++;
      }

      const data = entries.map((e) => `${JSON.stringify(e)}\n`).join('');
      try {
        await this.writeToFile(this.logPath, 'a', data);
        if (!this.fileExistsOnDisk) {
          await this.fs.fsyncDir(this.dataDir);
          this.fileExistsOnDisk = true;
        }
      } catch (err) {
        await this.writeEntriesAtomic(this.entries).catch(() => undefined);
        throw err;
      }
      this.entries.push(...entries);
    });
  }

  get(offset: number): LogEntry | undefined {
    if (!Number.isInteger(offset) || offset < 1 || offset > this.entries.length) {
      return undefined;
    }
    return this.entries[offset - 1];
  }

  lastOffset(): number {
    return this.entries.length;
  }

  lastTerm(): number {
    return this.entries.length === 0 ? 0 : this.entries[this.entries.length - 1].term;
  }

  termAt(offset: number): number {
    if (!Number.isInteger(offset) || offset <= 0 || offset > this.entries.length) {
      return 0;
    }
    return this.entries[offset - 1].term;
  }

  slice(fromOffset: number, maxCount?: number): LogEntry[] {
    const startIdx = Math.max(0, fromOffset - 1);
    if (startIdx >= this.entries.length) return [];
    if (maxCount === undefined) return this.entries.slice(startIdx);
    if (maxCount <= 0) return [];
    return this.entries.slice(startIdx, startIdx + maxCount);
  }

  async truncateFrom(offset: number): Promise<void> {
    return this.runSerialized(async () => {
      if (!Number.isInteger(offset) || offset < 1) {
        throw new Error(`Invalid truncate offset: ${offset}`);
      }
      if (offset > this.entries.length) return;

      const surviving = this.entries.slice(0, offset - 1);
      await this.writeEntriesAtomic(surviving);
      this.entries = surviving;
    });
  }

  private async writeEntriesAtomic(entries: LogEntry[]): Promise<void> {
    const content = entries.map((e) => `${JSON.stringify(e)}\n`).join('');
    await this.writeToFile(this.tmpPath, 'w', content);
    await this.fs.rename(this.tmpPath, this.logPath);
    await this.fs.fsyncDir(this.dataDir);
    this.fileExistsOnDisk = true;
  }

  private async writeToFile(filePath: string, flags: string, content: string): Promise<void> {
    await this.fs.mkdir(this.dataDir, { recursive: true });
    const fh = await this.fs.open(filePath, flags);
    try {
      await fh.writeFile(content, 'utf8');
      await fh.sync();
      await fh.close();
    } catch (err) {
      await fh.close().catch(() => undefined);
      throw err;
    }
  }
}
