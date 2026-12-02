/**
 * Composition root của lõi cụm — owner: Qbao (QB-07, QB-08).
 * Chỉ file trong src/bootstrap/ và src/main.ts được `new` các lớp hạ tầng cụ thể
 * (TcpTransport, LogStore, MetaStore, RaftActionLog, ...). Kiểm bởi test/architecture.
 */
import type { ActionLogPort } from '../replication/action-log.port';
import type { ProcessedLookup, SnapshotPort, StateHashProvider } from '../replication/hooks.port';
import type { FaultInjectorPort } from '../transport/fault-injector';
import type { ForwardPort } from '../transport/forward.port';
import type { NodeStatus } from '../shared/status';

export interface CoreDeps {
  nodeId: number;
  configPath: string;
  dataDir: string;
  lookupProcessed: ProcessedLookup;
  stateHash: StateHashProvider;
}

export interface Core {
  actionLog: ActionLogPort;
  snapshots: SnapshotPort;
  faults: FaultInjectorPort;
  forward: ForwardPort;
  /** Id các node khác, để CommandForwarder hỏi WhoIsGM lần lượt. */
  peers: number[];
  status(): NodeStatus;
  stop(): Promise<void>;
}

export async function startCore(_deps: CoreDeps): Promise<Core> {
  throw new Error('TODO QB-07/QB-08');
}
