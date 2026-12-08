/** Cluster dashboard: one card per node (GET /status) and every fault of the HTTP admin (docs/08 §8.3). */
import { useState } from 'react';
import { admin, ENTRY_TYPES, type FaultRules, NODE_IDS, type NodeStatus, sim } from './api';
import type { ClusterView } from './cluster';

type Rules = Record<number, FaultRules | undefined>;

export function ClusterPanel({ cluster }: { cluster: ClusterView }) {
  const [rules, setRules] = useState<Rules>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [groupA, setGroupA] = useState<number[]>([]);
  const [afterType, setAfterType] = useState('NightResolved');
  const live = NODE_IDS.filter((id) => cluster.status[id]);
  const gmId = cluster.gm?.nodeId ?? null;

  async function act(label: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
      setMsg({ ok: true, text: label });
    } catch (e) {
      setMsg({ ok: false, text: `${label}: ${(e as Error).message}` });
    }
  }

  const fault = (id: number, path: string, body: unknown = {}) =>
    admin.fault(id, path, body).then((r) => {
      if ('dropPct' in r) setRules((x) => ({ ...x, [id]: r as FaultRules }));
      if (path === 'kill') setRules((x) => ({ ...x, [id]: undefined }));
    });

  async function partition(a: number[]) {
    const b = NODE_IDS.filter((id) => !a.includes(id));
    await act(`Chia mạng {${a.join(', ')}} | {${b.join(', ')}}`, () =>
      Promise.all(live.map((id) => fault(id, 'partition', { reachable: a.includes(id) ? a : b }))),
    );
  }

  const isolateGm = () => {
    if (gmId === null) return setMsg({ ok: false, text: 'Chưa có GM' });
    const buddy = NODE_IDS.find((id) => id !== gmId)!;
    setGroupA([gmId, buddy]);
    void partition([gmId, buddy]);
  };

  return (
    <section className="cluster">
      <div className="cluster-head">
        <h2>Cụm 5 node</h2>
        <span className="muted">
          {cluster.gm ? <>GM: <b>node {cluster.gm.nodeId}</b> · term {cluster.gm.term}{cluster.gm.ready ? '' : ' (chờ NoOp)'}</> : <b className="warn">Chưa có GM (đang bầu)</b>}
          {' · '}quorum 3/5 · {cluster.sim ? 'chế độ mô phỏng (demo:sim)' : 'cụm thật'}
        </span>
      </div>

      <div className="tools">
        <button className="danger" disabled={gmId === null} onClick={() => void act(`Kill GM (node ${gmId})`, () => fault(gmId!, 'kill'))}>💀 Kill GM</button>
        <span className="sep" />
        <label>Kill GM ngay sau khi ghi</label>
        <select value={afterType} onChange={(e) => setAfterType(e.target.value)}>
          {ENTRY_TYPES.map((t) => <option key={t}>{t}</option>)}
        </select>
        <button disabled={gmId === null} onClick={() => void act(`kill-after ${afterType} trên node ${gmId}`, () => fault(gmId!, 'kill-after', { entryType: afterType }))}>⏱ Đặt bẫy</button>
        <span className="sep" />
        <label>Nhóm A:</label>
        {NODE_IDS.map((id) => (
          <label key={id} className="check">
            <input type="checkbox" checked={groupA.includes(id)} onChange={(e) => setGroupA(e.target.checked ? [...groupA, id].sort() : groupA.filter((x) => x !== id))} />
            {id}
          </label>
        ))}
        <button disabled={groupA.length === 0 || groupA.length === 5} onClick={() => void partition(groupA)}>✂ Chia mạng A | B</button>
        <button onClick={isolateGm}>✂ Cô lập GM (2 | 3)</button>
        <button className="ok" onClick={() => void act('Heal mọi node', () => Promise.all(live.map((id) => fault(id, 'heal'))))}>🩹 Heal tất cả</button>
      </div>
      {msg && <div className={msg.ok ? 'flash ok' : 'flash err'}>{msg.ok ? '✔' : '✖'} {msg.text}</div>}

      <div className="nodes">
        {NODE_IDS.map((id) => (
          <NodeCard
            key={id}
            id={id}
            s={cluster.status[id] ?? null}
            rules={cluster.status[id] ? rules[id] : undefined}
            majorityHash={cluster.majorityHash}
            maxApplied={Math.max(0, ...live.map((x) => cluster.status[x]!.lastApplied))}
            simAlive={cluster.sim ? cluster.sim[id] ?? false : null}
            act={act}
            fault={fault}
          />
        ))}
      </div>
    </section>
  );
}

interface CardProps {
  id: number;
  s: NodeStatus | null;
  rules?: FaultRules;
  majorityHash: string | null;
  maxApplied: number;
  simAlive: boolean | null;
  act: (label: string, fn: () => Promise<unknown>) => Promise<void>;
  fault: (id: number, path: string, body?: unknown) => Promise<void>;
}

function NodeCard({ id, s, rules, majorityHash, maxApplied, simAlive, act, fault }: CardProps) {
  const [drop, setDrop] = useState(30);
  const [delay, setDelay] = useState(300);
  const [pause, setPause] = useState(5);
  if (!s) {
    return (
      <div className="node down">
        <div className="node-title"><b>Node {id}</b><span className="badge badge-down">DOWN</span></div>
        <p className="muted">Không trả lời /status</p>
        {simAlive !== null ? (
          <button className="ok" onClick={() => void act(`Khởi động lại node ${id}`, () => sim.restart(id))}>▶ Khởi động lại</button>
        ) : (
          <p className="hint">Khởi động lại: <code>docker compose start node-{id}</code></p>
        )}
      </div>
    );
  }
  const synced = s.lastApplied === maxApplied;
  const hashOk = !synced || s.stateHash === majorityHash;
  const paused = rules && rules.pausedUntil > Date.now();
  return (
    <div className={`node ${s.role === 'GM' ? 'gm' : ''}`}>
      <div className="node-title">
        <b>Node {id}</b>
        <span className={`badge badge-${s.role.toLowerCase()}`}>{s.role === 'GM' ? '👑 GM' : s.role}</span>
      </div>
      <table className="kv">
        <tbody>
          <tr><td>term</td><td>{s.term}{s.role === 'GM' && !s.ready ? ' (chờ NoOp)' : ''}</td></tr>
          <tr><td>leader</td><td>{s.leaderId ?? '—'}</td></tr>
          <tr><td>commit / applied</td><td>{s.commitOffset} / {s.lastApplied}{!synced && <span className="warn"> (trễ {maxApplied - s.lastApplied})</span>}</td></tr>
          <tr><td>lamport</td><td>{s.lamport}</td></tr>
          <tr>
            <td>stateHash</td>
            <td><code className={hashOk ? 'hash-ok' : 'hash-bad'} title={s.stateHash}>{s.stateHash.slice(0, 10)}</code> {synced ? (hashOk ? '✓' : '≠') : ''}</td>
          </tr>
          <tr>
            <td>nghe thấy</td>
            <td>{s.peers.map((p) => <span key={p.nodeId} className={`peer ${p.status}`} title={p.status}>{p.nodeId}</span>)}</td>
          </tr>
        </tbody>
      </table>
      {rules && (rules.dropPct > 0 || rules.delayMs > 0 || rules.reachable || paused) && (
        <div className="chips">
          {rules.dropPct > 0 && <span className="chip">drop {rules.dropPct}%</span>}
          {rules.delayMs > 0 && <span className="chip">delay {rules.delayMs} ms</span>}
          {rules.reachable && <span className="chip">chỉ nói với {rules.reachable.join(',')}</span>}
          {paused && <span className="chip">pause tới {new Date(rules.pausedUntil).toLocaleTimeString()}</span>}
        </div>
      )}
      <div className="node-actions">
        <button className="danger" onClick={() => void act(`Kill node ${id}`, () => fault(id, 'kill'))}>💀 Kill</button>
        <button className="ok" onClick={() => void act(`Heal node ${id}`, () => fault(id, 'heal'))}>🩹 Heal</button>
        <span className="inline">
          <input type="number" min={1} max={3600} value={pause} onChange={(e) => setPause(Number(e.target.value))} />s
          <button onClick={() => void act(`Pause node ${id} ${pause}s`, () => fault(id, 'pause', { seconds: pause }))}>⏸ Pause</button>
        </span>
        <span className="inline">
          <input type="number" min={0} max={100} value={drop} onChange={(e) => setDrop(Number(e.target.value))} />%
          <button onClick={() => void act(`Drop ${drop}% ở node ${id}`, () => fault(id, 'drop', { pct: drop }))}>Drop</button>
        </span>
        <span className="inline">
          <input type="number" min={0} max={60000} value={delay} onChange={(e) => setDelay(Number(e.target.value))} />ms
          <button onClick={() => void act(`Delay ${delay} ms ở node ${id}`, () => fault(id, 'delay', { ms: delay }))}>Delay</button>
        </span>
      </div>
    </div>
  );
}
