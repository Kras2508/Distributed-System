/**
 * Stats RPC wiring (QB, for KR-10): both ends of StatsPrepare / StatsDecision over the cluster's TCP RPC
 * (docs/08 §8.1, port 4100 in docs/03).
 *  - Node side: `createStatsClient` sends through the node's own RpcClient, so every request carries the
 *    node's term. startCore exposes it as `core.stats` when cluster.json has a `stats` entry.
 *  - Stats side: `startStatsServer` answers the nodes. Its TermGate keeps the highest term seen: PREPARE or
 *    a decision from a deposed GM (lower term) is dropped without a reply (docs/08, ADR-18), the new GM resends.
 */
import { LamportClock } from '../clock/lamport';
import { ClusterConfig } from '../cluster/cluster-config';
import type { NodeId } from '../shared/types/envelope';
import type { Decision, GameResult, StatsParticipant, Vote } from '../stats/stats-participant';
import type { StatsClient } from '../stats/two-phase-coordinator';
import { FaultInjector } from '../transport/fault-injector';
import { RequestIds, RpcServer, TermGate, type RpcClient } from '../transport/rpc';
import { TcpTransport } from '../transport/tcp-transport';

interface PrepareArgs {
  txId: string;
  result: GameResult;
}
interface DecisionArgs {
  txId: string;
  decision: Decision;
}

/**
 * StatsClient over `rpc` to the Stats service `statsId`. Never throws: no reply (timeout, dropped) or an unknown vote
 * → null / false.
 */
export function createStatsClient(rpc: RpcClient, statsId: NodeId): StatsClient {
  return {
    async prepare(txId, result, timeoutMs) {
      try {
        const env = await rpc.call<PrepareArgs, { vote: unknown }>(statsId, 'StatsPrepare', { txId, result }, timeoutMs);
        const vote = env.payload?.vote;
        // Anything but a known vote counts as no vote: the coordinator then aborts (docs/07 §7.10).
        return vote === 'VOTE-COMMIT' || vote === 'VOTE-ABORT' ? vote : null;
      } catch {
        return null;
      }
    },
    async decide(txId, decision, timeoutMs) {
      try {
        const env = await rpc.call<DecisionArgs, { ack: boolean }>(statsId, 'StatsDecision', { txId, decision }, timeoutMs);
        return env.payload.ack === true;
      } catch {
        return false;
      }
    },
  };
}

export interface StatsServerDeps {
  configPath: string;
  participant: Pick<StatsParticipant, 'prepare' | 'decide'>;
  /** Address to listen on (default: the `stats.host` of cluster.json; use 0.0.0.0 inside Docker). */
  listenHost?: string;
  onError?: (err: unknown) => void;
}

export interface StatsServer {
  /** Highest term seen from a GM (requests with a lower one are dropped). */
  term(): number;
  stop(): Promise<void>;
}

/** Starts the Stats service's RPC endpoint from cluster.json (`stats` entry + every node as a peer). */
export async function startStatsServer(deps: StatsServerDeps): Promise<StatsServer> {
  const { stats, nodes } = await ClusterConfig.statsFromFile(deps.configPath);
  const onError = deps.onError ?? (() => undefined);
  const transport = new TcpTransport({
    selfId: stats.id,
    host: deps.listenHost ?? stats.host,
    rpcPort: stats.rpcPort,
    peers: nodes,
    faultInjector: new FaultInjector({ selfId: stats.id, seed: stats.id }),
    onHandlerError: onError,
  });
  // Stats has no election: its "term" is only the highest GM term seen, kept in memory (a restart forgets it,
  // which merely accepts one more stale request; the participant is idempotent by txId either way).
  let highestTerm = 0;
  const termGate = new TermGate({
    currentTerm: () => highestTerm,
    onHigherTerm: (term) => {
      highestTerm = term;
    },
  });
  const server = new RpcServer({
    selfId: stats.id,
    transport,
    clock: new LamportClock(),
    termGate,
    requestIds: new RequestIds(stats.id),
    onHandlerError: onError,
  });
  server.register<PrepareArgs, { vote: Vote }>('StatsPrepare', async (_from, env) => ({
    vote: await deps.participant.prepare(env.payload.txId, env.payload.result),
  }));
  server.register<DecisionArgs, { ack: boolean }>('StatsDecision', async (_from, env) => {
    await deps.participant.decide(env.payload.txId, env.payload.decision);
    return { ack: true };
  });
  await transport.start();
  return {
    term: () => highestTerm,
    stop: () => transport.stop(),
  };
}
