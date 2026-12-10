/**
 * Stats service process, the 2PC participant (KR-10a, docs/07 §7.10). Owner: Kras.
 *   npm run stats [-- --reject]          (env: CLUSTER_CONFIG, STATS_DATA, STATS_LISTEN_HOST)
 * Keeps results in STATS_DATA (default data/stats-data.json) and answers StatsPrepare / StatsDecision on the
 * `stats` entry of cluster.json (port 4100). --reject votes ABORT on every new game, to demo the abort path.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { startStatsServer } from '../src/bootstrap/stats-rpc';
import { FileStatsStore } from '../src/stats/file-store';
import { StatsParticipant } from '../src/stats/stats-participant';

async function main(): Promise<void> {
  const configPath = process.env.CLUSTER_CONFIG ?? 'config/cluster.local.json';
  const dataPath = process.env.STATS_DATA ?? 'data/stats-data.json';
  const reject = process.argv.includes('--reject');
  mkdirSync(dirname(dataPath), { recursive: true });
  const participant = new StatsParticipant(new FileStatsStore(dataPath), { reject });
  const server = await startStatsServer({
    configPath,
    participant,
    // Default: the `stats.host` of the config (127.0.0.1 locally). Docker sets STATS_LISTEN_HOST=0.0.0.0.
    listenHost: process.env.STATS_LISTEN_HOST,
    onError: (err) => console.error('stats:', err),
  });
  console.log(`Stats service: ${configPath}, data ${dataPath}${reject ? ', --reject (votes ABORT)' : ''}`);
  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
