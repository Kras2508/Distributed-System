import type { NodeId } from '../shared/types/envelope';

/**
 * Envelope.requestId source of one node: `${selfId}-${incarnation}-${seq}` (docs/08 §8.1). The node's
 * RpcClient (requests) and RpcServer (replies) share one, so every envelope the node sends has its own
 * requestId, and the incarnation (start time, base 36) keeps a restarted node from repeating an earlier
 * run's ids.
 */
export class RequestIds {
  private readonly prefix: string;
  private seq = 0;

  constructor(selfId: NodeId, incarnation: string = Date.now().toString(36)) {
    this.prefix = `${selfId}-${incarnation}-`;
  }

  next(): string {
    return `${this.prefix}${++this.seq}`;
  }
}
