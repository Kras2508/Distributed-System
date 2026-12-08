import { useState } from 'react';
import { ClusterPanel } from './ClusterPanel';
import { useCluster } from './cluster';
import { LogPanel } from './LogPanel';
import { PlayerCard } from './PlayerCard';
import { client, players, usePlayers } from './store';
import { NIGHT_KIND_OF_ROLE } from './text';

const NAMES = ['An', 'Bình', 'Chi', 'Dũng', 'Em', 'Giang', 'Hà', 'Khoa', 'Lan', 'Minh'];

export function App() {
  const cluster = useCluster();
  const list = usePlayers();
  const [tab, setTab] = useState<'game' | 'log'>('game');
  const [name, setName] = useState('');
  const [showInvalid, setShowInvalid] = useState(false);

  const addMany = (n: number) => {
    const used = new Set(list.map((p) => p.name));
    // One after another, so the join order (and the host = first player) follows the panel order.
    NAMES.filter((x) => !used.has(x)).slice(0, n).forEach((x, i) => setTimeout(() => players.add(x), i * 400));
  };

  const startAsHost = () => {
    const host = players.all().find((c) => {
      const s = c.getSnapshot();
      return s.playerId && s.view?.hostId === s.playerId;
    });
    host?.startGame();
  };

  /** Every bot does a random allowed action for the current phase (saves clicks during the demo). */
  const autoPlay = () => {
    for (const c of players.all()) {
      const s = c.getSnapshot();
      const v = s.view;
      const me = v?.players.find((p) => p.playerId === s.playerId);
      if (!v || !me?.alive || v.phaseClosed || s.pending) continue;
      const others = v.players.filter((p) => p.alive && p.playerId !== s.playerId);
      const wolves = (s.events.filter((e) => e.name === 'WolfTeam').pop()?.data.wolves as string[] | undefined) ?? [];
      const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
      if (v.phase === 'NIGHT') {
        const kind = v.you.role ? NIGHT_KIND_OF_ROLE[v.you.role] : undefined;
        const pool = kind === 'kill' ? others.filter((p) => !wolves.includes(p.playerId)) : kind === 'protect' ? v.players.filter((p) => p.alive) : others;
        const t = kind && pick(pool);
        if (kind && t) c.night(kind, t.playerId, t.name);
      } else if (v.phase === 'DAY') {
        const t = pick(others);
        if (t) c.vote(t.playerId, t.name);
      }
    }
  };

  return (
    <div className="app">
      <header>
        <h1>🐺 WolfNet <span className="muted">Ma Sói phân tán · bảng demo</span></h1>
        <nav className="tabs">
          <button className={tab === 'game' ? 'active' : ''} onClick={() => setTab('game')}>Người chơi</button>
          <button className={tab === 'log' ? 'active' : ''} onClick={() => setTab('log')}>Log nhân bản</button>
        </nav>
      </header>

      <ClusterPanel cluster={cluster} />

      {tab === 'game' ? (
        <section>
          <div className="tools">
            <input placeholder="Tên người chơi" value={name} maxLength={32} onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { players.add(name.trim()); setName(''); } }} />
            <button disabled={!name.trim()} onClick={() => { players.add(name.trim()); setName(''); }}>+ Thêm</button>
            <button onClick={() => addMany(6)}>+ 6 người chơi</button>
            <button onClick={() => addMany(1)}>+ 1</button>
            <span className="sep" />
            <button onClick={startAsHost} disabled={list.length === 0}>▶ Chủ phòng bắt đầu ván</button>
            <button onClick={autoPlay} disabled={list.length === 0}>🤖 Mọi người tự hành động</button>
            <label className="check"><input type="checkbox" checked={showInvalid} onChange={(e) => setShowInvalid(e.target.checked)} />hiện cả lệnh sai (demo bị reject)</label>
            <span className="grow" />
            <button className="danger" onClick={() => { if (confirm('Xoá mọi người chơi trên trang này?')) players.clear(); }} disabled={list.length === 0}>Xoá hết</button>
          </div>
          {list.length === 0 && <p className="muted center">Chưa có người chơi. Bấm “+ 6 người chơi” để tạo nhanh (mỗi người nối một node khác nhau).</p>}
          <div className="players">
            {list.map((p) => <PlayerCard key={p.key} c={client(p.key)} showInvalid={showInvalid} />)}
          </div>
        </section>
      ) : (
        <LogPanel cluster={cluster} />
      )}
    </div>
  );
}
