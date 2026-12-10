/** Polls GET /status on every node (and the simulation, when it runs) once a second. */
import { useEffect, useState } from 'react';
import { admin, NODE_IDS, type NodeStatus, sim } from './api';

export interface ClusterView {
  status: Record<number, NodeStatus | null>;
  /** null: not running the demo simulation (real cluster). */
  sim: Record<number, boolean> | null;
  gm: NodeStatus | null;
  /** The hash most up-to-date nodes agree on, to highlight a node that diverged. */
  majorityHash: string | null;
}

export function useCluster(intervalMs = 1000): ClusterView {
  const [view, setView] = useState<ClusterView>({ status: {}, sim: null, gm: null, majorityHash: null });
  useEffect(() => {
    let stop = false;
    const poll = async () => {
      const results = await Promise.all(NODE_IDS.map((id) => admin.status(id).catch(() => null)));
      const simNodes = await sim.nodes().catch(() => null);
      if (stop) return;
      const status = Object.fromEntries(NODE_IDS.map((id, i) => [id, results[i]]));
      const live = results.filter((s): s is NodeStatus => s !== null);
      const gm = live.filter((s) => s.role === 'GM').sort((a, b) => b.term - a.term)[0] ?? null;
      const maxApplied = Math.max(0, ...live.map((s) => s.lastApplied));
      const top = live.filter((s) => s.lastApplied === maxApplied).map((s) => s.stateHash);
      setView({
        status,
        sim: simNodes ? Object.fromEntries(simNodes.map((n) => [n.id, n.alive])) : null,
        gm,
        majorityHash: top[0] ?? null,
      });
    };
    void poll();
    const t = setInterval(() => void poll(), intervalMs);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [intervalMs]);
  return view;
}
