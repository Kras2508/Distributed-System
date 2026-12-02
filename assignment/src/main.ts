/**
 * Bootstrap một node (QB-08 + KR-04/05/08).
 * Thứ tự: nạp config → MetaStore/LogStore/Snapshot → replay → Transport + RPC →
 * Consensus + Replication → GameStateMachine + PhaseController → Gateway + Admin.
 */
async function main(): Promise<void> {
  const nodeId = Number(process.env.NODE_ID);
  if (!Number.isInteger(nodeId)) throw new Error('NODE_ID chưa đặt');
  // TODO QB-08, KR-04, KR-05, KR-08
  console.log(`WolfNet node ${nodeId}: chưa có cài đặt`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
