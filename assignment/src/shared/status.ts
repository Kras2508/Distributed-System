/** Dữ liệu GET /status (docs/08 §8.3). HỢP ĐỒNG — owner: Qbao, dùng bởi admin của Kras. */
import type { NodeId } from './envelope';

export type Role = 'BACKUP' | 'CANDIDATE' | 'GM';

export interface NodeStatus {
  nodeId: NodeId;
  role: Role;
  term: number;
  leaderId: NodeId | null;
  /** GM đã commit NoOp của term mình. */
  ready: boolean;
  lastOffset: number;
  commitOffset: number;
  lastApplied: number;
  stateHash: string;
  lamport: number;
  peers: { nodeId: NodeId; status: 'alive' | 'suspected'; lastHeardMs: number }[];
}
