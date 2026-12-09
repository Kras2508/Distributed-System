/**
 * DEMO ONLY: runs the simulated 5-node cluster (sim-cluster.ts) plus a tiny control API for the web UI.
 *   npm run demo:sim            (env: CLUSTER_CONFIG, SIM_PORT=5099, NIGHT_MS, DAY_MS, LOG_LEVEL)
 * Each node serves the real Socket.IO /game on :300x and the real HTTP admin on :500x.
 * Control API (what Docker/`npm run cluster:local` would do by hand):
 *   GET /nodes → [{id, alive}]     POST /restart/:id     POST /kill/:id
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { SimCluster } from './sim-cluster';

const configPath = process.env.CLUSTER_CONFIG ?? 'config/cluster.local.json';
const port = Number(process.env.SIM_PORT ?? 5099);
const config = JSON.parse(readFileSync(configPath, 'utf8')) as { nodes: { id: number }[]; phaseDeadlineMs: { NIGHT: number; DAY: number } };
const deadlines = {
  NIGHT: Number(process.env.NIGHT_MS ?? config.phaseDeadlineMs.NIGHT),
  DAY: Number(process.env.DAY_MS ?? config.phaseDeadlineMs.DAY),
};

async function main(): Promise<void> {
  const sim = new SimCluster({ ids: config.nodes.map((n) => n.id), configPath, deadlines });
  await sim.startAll();

  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'OPTIONS') return void res.end();
    const send = (code: number, body: unknown) => {
      res.statusCode = code;
      res.end(JSON.stringify(body));
    };
    const m = /^\/(restart|kill)\/(\d+)$/.exec(req.url ?? '');
    if (req.method === 'GET' && req.url === '/nodes') return send(200, sim.list());
    if (req.method === 'POST' && m) {
      const id = Number(m[2]);
      const run = m[1] === 'restart' ? sim.start(id) : sim.kill(id);
      return void run.then(() => send(200, sim.list()), (err: unknown) => send(400, { error: String(err) }));
    }
    send(404, { error: 'not found' });
  });
  server.listen(port, () => {
    console.log(`WolfNet SIM: ${config.nodes.length} node (game :300x, admin :500x), control :${port}`);
    console.log(`Deadline pha: đêm ${deadlines.NIGHT / 1000}s, ngày ${deadlines.DAY / 1000}s. Mở UI: cd frontend && npm run dev`);
  });
  const shutdown = async () => {
    server.close();
    await sim.stopAll();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
