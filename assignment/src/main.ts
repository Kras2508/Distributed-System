/**
 * Điểm vào của một node. File này cố định: Qbao sửa src/bootstrap/core.ts, Kras sửa src/bootstrap/app.ts,
 * không ai cần sửa main.ts nên không conflict.
 */
import { startCore } from './bootstrap/core';
import { createApp } from './bootstrap/app';

async function main(): Promise<void> {
  const nodeId = Number(process.env.NODE_ID);
  if (!Number.isInteger(nodeId)) throw new Error('NODE_ID chưa đặt');
  const app = createApp(nodeId);
  const core = await startCore({
    nodeId,
    configPath: process.env.CLUSTER_CONFIG ?? 'config/cluster.json',
    dataDir: process.env.DATA_DIR ?? `data/node-${nodeId}`,
    lookupProcessed: app.hooks.lookupProcessed,
    stateHash: app.hooks.stateHash,
  });
  await app.attach(core);
  const shutdown = async () => {
    await app.stop();
    await core.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
