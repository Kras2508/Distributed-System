/** Interface Transport (M1). Owner: Qbao. TcpTransport và InMemoryTransport cùng cài đặt. */
import type { Envelope, NodeId } from '../shared/envelope';

export interface TransportPort {
  start(): Promise<void>;
  /** One-way; có thể mất. Ngữ nghĩa request/reply nằm ở RpcClient. */
  send(to: NodeId, env: Envelope): void;
  onMessage(handler: (from: NodeId, env: Envelope) => void): void;
  stop(): Promise<void>;
}
