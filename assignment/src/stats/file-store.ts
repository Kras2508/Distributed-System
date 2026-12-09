/**
 * Durable storage of the Stats participant: `stats-data.json`, written to a temp file, fsynced, then renamed
 * (atomic on POSIX), so a crash never leaves a half-written file (KR-10a). Owner: Kras.
 */
import { open, readFile, rename } from 'node:fs/promises';
import type { StatsData, StatsStore } from './stats-participant';

export class FileStatsStore implements StatsStore {
  constructor(private readonly path: string) {}

  async load(): Promise<StatsData | null> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8')) as StatsData;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async save(data: StatsData): Promise<void> {
    const tmp = `${this.path}.tmp`;
    const f = await open(tmp, 'w');
    try {
      await f.writeFile(JSON.stringify(data, null, 2));
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(tmp, this.path);
  }
}
