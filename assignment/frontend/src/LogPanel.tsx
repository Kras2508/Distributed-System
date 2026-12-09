/** Replicated log as each node sees it (GET /log on every node), merged by offset or by Lamport time. */
import { useEffect, useState } from 'react';
import { admin, type AdminLogLine, NODE_IDS } from './api';
import type { ClusterView } from './cluster';

interface Row {
  e: AdminLogLine;
  nodes: number[];
}

export function LogPanel({ cluster }: { cluster: ClusterView }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [order, setOrder] = useState<'offset' | 'lamport'>('offset');
  const [hideNoOp, setHideNoOp] = useState(false);
  const [names, setNames] = useState(new Map<string, string>());

  useEffect(() => {
    let stop = false;
    const poll = async () => {
      const live = NODE_IDS.filter((id) => cluster.status[id]);
      const logs = await Promise.all(live.map((id) => admin.log(id).then((r) => [id, r.entries] as const).catch(() => [id, []] as const)));
      if (stop) return;
      const byOffset = new Map<number, Row>();
      const nm = new Map<string, string>();
      for (const [id, entries] of logs) {
        for (const e of entries) {
          const r = byOffset.get(e.offset) ?? { e, nodes: [] };
          r.nodes.push(id);
          byOffset.set(e.offset, r);
          if (e.type === 'PlayerJoined') {
            const p = e.payload as { playerId: string; name: string };
            nm.set(p.playerId, p.name);
          }
        }
      }
      setNames(nm);
      setRows([...byOffset.values()]);
    };
    void poll();
    const t = setInterval(() => void poll(), 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Object.values(cluster.status).filter(Boolean).length]);

  const shown = rows
    .filter((r) => !hideNoOp || r.e.type !== 'NoOp')
    .sort((a, b) => (order === 'offset' ? b.e.offset - a.e.offset : b.e.lamport - a.e.lamport || b.e.offset - a.e.offset));
  const live = NODE_IDS.filter((id) => cluster.status[id]);

  return (
    <section className="log">
      <div className="tools">
        <b>Log đã commit ({rows.length} entry)</b>
        <span className="sep" />
        <label className="check"><input type="radio" checked={order === 'offset'} onChange={() => setOrder('offset')} /> theo offset</label>
        <label className="check"><input type="radio" checked={order === 'lamport'} onChange={() => setOrder('lamport')} /> theo Lamport (gộp log)</label>
        <label className="check"><input type="checkbox" checked={hideNoOp} onChange={(e) => setHideNoOp(e.target.checked)} /> ẩn NoOp</label>
        <span className="muted small">Cột "có ở node": node nào đã nhận entry này. Node bị cô lập sẽ thiếu entry mới, heal xong thì bắt kịp.</span>
      </div>
      <div className="table-wrap">
        <table className="grid">
          <thead>
            <tr><th>offset</th><th>term</th><th>lamport</th><th>type</th><th>client</th><th>payload</th><th>có ở node</th></tr>
          </thead>
          <tbody>
            {shown.slice(0, 300).map(({ e, nodes }) => (
              <tr key={e.offset} className={`t-${e.type}`}>
                <td>{e.offset}</td>
                <td>{e.term}</td>
                <td>{e.lamport}</td>
                <td><b>{e.type}</b></td>
                <td>{e.clientId ? names.get(e.clientId) ?? e.clientId.slice(0, 10) : '—'}</td>
                <td className="payload">{summary(e, names)}</td>
                <td>{live.map((id) => <span key={id} className={`peer ${nodes.includes(id) ? 'alive' : 'suspected'}`}>{id}</span>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function summary(e: AdminLogLine, names: Map<string, string>): string {
  const p = (e.payload ?? {}) as Record<string, unknown>;
  const n = (id: unknown) => names.get(String(id)) ?? String(id);
  switch (e.type) {
    case 'PlayerJoined': return `${String(p.name)} (tokenHash ${String(p.tokenHash).slice(0, 8)}…)`;
    case 'GameStarted': return `seed ${String(p.seed)}, bởi ${n(p.requestedBy)}`;
    case 'NightAction': return `${String(p.kind)} → ${n(p.targetId)}`;
    case 'CastVote': return `treo → ${n(p.targetId)}`;
    case 'NightResolved': return `chết: [${(p.deaths as string[] ?? []).map(n).join(', ')}]`;
    case 'VoteTallied': return `treo: ${p.hanged ? n(p.hanged) : 'không ai'}`;
    default: return JSON.stringify(p);
  }
}
