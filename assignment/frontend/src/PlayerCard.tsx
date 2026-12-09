/** One player's screen: connection, own role, phase, players with the actions allowed now, private info, events. */
import { useEffect, useState } from 'react';
import { NODE_IDS } from './api';
import type { PlayerClient, PlayerSnapshot, View, WireEvent } from './player';
import { players, usePlayer } from './store';
import { COMMAND, KIND, NIGHT_KIND_OF_ROLE, PHASE, reason, ROLE, TEAM } from './text';

export function PlayerCard({ c, showInvalid }: { c: PlayerClient; showInvalid: boolean }) {
  const s = usePlayer(c);
  const [tab, setTab] = useState<'events' | 'notes'>('events');
  const v = s.view;
  const names = new Map(v?.players.map((p) => [p.playerId, p.name]) ?? []);
  const nameOf = (id: unknown) => names.get(String(id)) ?? String(id).slice(0, 10);
  const role = v?.you.role ?? null;
  const me = v?.players.find((p) => p.playerId === s.playerId);

  return (
    <div className={`player ${role ? ROLE[role]?.cls ?? '' : ''} ${me && !me.alive ? 'dead' : ''}`}>
      <div className="player-head">
        <span className={`dot ${s.conn}`} title={s.conn} />
        <b className="pname">{s.name}</b>
        {role && <span className="role-badge">{ROLE[role]?.icon} {ROLE[role]?.label}</span>}
        {me && !me.alive && <span className="badge badge-down">☠ đã chết</span>}
        {v?.hostId && v.hostId === s.playerId && <span title="Chủ phòng">👑</span>}
        <span className="grow" />
        <label className="muted small">node</label>
        <select value={s.nodeId} onChange={(e) => c.switchNode(Number(e.target.value))} title="Node cửa ngõ đang nối">
          {NODE_IDS.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
        <button className="icon" title="Xoá người chơi" onClick={() => players.remove(c.key)}>✕</button>
      </div>
      <div className="player-sub muted small">
        {s.playerId ? <>id <code>{s.playerId.slice(0, 14)}</code> · </> : null}
        clientSeq {s.clientSeq} · lastOffset {s.lastOffset} ·{' '}
        <label className="check"><input type="checkbox" checked={s.autoFailover} onChange={(e) => c.setAutoFailover(e.target.checked)} />tự đổi node</label>
        {s.conn === 'down' && !s.autoFailover && <button className="link" onClick={() => c.reconnect()}>nối lại</button>}
      </div>

      {s.cluster === 'waiting' && <div className="banner warn">⏳ Node báo cụm đang chờ GM mới…</div>}
      {s.pending && (
        <div className="banner pending">
          ⌛ Chờ ACK: {COMMAND[s.pending.event] ?? s.pending.event}{s.pending.detail ? ` → ${s.pending.detail}` : ''} · requestId <code>{String(s.pending.payload.requestId).slice(-8)}</code> · lần gửi {s.pending.tries}
        </div>
      )}
      {s.lastAck && !s.pending && (
        <div className={`banner ${s.lastAck.ok ? 'ok' : 'err'}`}>
          {s.lastAck.ok ? '✔' : '✖'} {COMMAND[s.lastAck.event] ?? s.lastAck.event}{s.lastAck.detail ? ` → ${s.lastAck.detail}` : ''}
          {s.lastAck.ok ? ` · đã commit offset ${s.lastAck.offset}` : ` · ${reason(s.lastAck.reason)}`}
        </div>
      )}

      {!c.joined ? (
        <div className="center">
          <button className="primary" disabled={Boolean(s.pending)} onClick={() => c.join()}>Tham gia phòng</button>
        </div>
      ) : v ? (
        <Game c={c} s={s} v={v} nameOf={nameOf} showInvalid={showInvalid} />
      ) : (
        <p className="muted center">Đang tải trạng thái…</p>
      )}

      <div className="tabs small">
        <button className={tab === 'events' ? 'active' : ''} onClick={() => setTab('events')}>Sự kiện ({s.events.length})</button>
        <button className={tab === 'notes' ? 'active' : ''} onClick={() => setTab('notes')}>Kết nối ({s.notes.length})</button>
      </div>
      <div className="feed">
        {tab === 'events'
          ? [...s.events].reverse().slice(0, 40).map((e) => (
              <div key={e.offset} className={`ev topic-${e.topic.split(':')[0]}`}>
                <span className="off">#{e.offset}</span> {describe(e, nameOf)}
              </div>
            ))
          : [...s.notes].reverse().map((n, i) => (
              <div key={i} className="ev">
                <span className="off">{new Date(n.at).toLocaleTimeString()}</span> {n.text}
              </div>
            ))}
      </div>
    </div>
  );
}

function Game({ c, s, v, nameOf, showInvalid }: { c: PlayerClient; s: PlayerSnapshot; v: View; nameOf: (id: unknown) => string; showInvalid: boolean }) {
  const role = v.you.role;
  const me = v.players.find((p) => p.playerId === s.playerId);
  const alive = Boolean(me?.alive);
  const open = !v.phaseClosed;
  const kind = role ? NIGHT_KIND_OF_ROLE[role] : undefined;
  const key = `${v.phase}:${v.round}`;
  const chosen = s.choice?.key === key ? s.choice.targetId : null;
  const wolves = lastData(s.events, 'WolfTeam')?.wolves as string[] | undefined;
  const isHost = v.hostId === s.playerId;
  const busy = Boolean(s.pending);

  const votes = new Map<string, number>();
  if (v.phase === 'DAY') {
    const roundStart = [...s.events].reverse().find((e) => e.name === 'PhaseStarted')?.offset ?? 0;
    const last = new Map<string, string>();
    for (const e of s.events) if (e.name === 'VoteCast' && e.offset > roundStart) last.set(String(e.data.voterId), String(e.data.targetId));
    for (const t of last.values()) votes.set(t, (votes.get(t) ?? 0) + 1);
  }

  function action(pId: string, pAlive: boolean, pName: string) {
    if (busy) return null;
    if (v.phase === 'NIGHT' && kind && (showInvalid || (alive && open && pAlive && !(kind === 'kill' && wolves?.includes(pId)) && !(kind === 'inspect' && pId === s.playerId)))) {
      return <button className={`act act-${kind}`} onClick={() => c.night(kind, pId, pName)}>{KIND[kind].label}</button>;
    }
    if (v.phase === 'DAY' && (showInvalid || (alive && open && pAlive && pId !== s.playerId))) {
      return <button className="act act-vote" onClick={() => c.vote(pId, pName)}>Treo</button>;
    }
    return null;
  }

  return (
    <div className="game">
      <div className="phase">
        <span className="phase-name">{PHASE[v.phase]}{v.round > 0 && v.phase !== 'LOBBY' ? ` ${v.round}` : ''}</span>
        {(v.phase === 'NIGHT' || v.phase === 'DAY') && (v.phaseClosed ? <span className="badge">đã đóng, chờ kết quả</span> : <Countdown s={s} v={v} />)}
        {v.winner && <span className="winner">{TEAM[v.winner] ?? v.winner}</span>}
      </div>

      {v.phase === 'LOBBY' && (
        <div className="hint-row">
          {v.players.length} người trong phòng (cần ≥ 5).{' '}
          {isHost ? <button className="primary" disabled={busy} onClick={() => c.startGame()}>▶ Bắt đầu ván</button> : <span className="muted">Chờ chủ phòng bắt đầu…</span>}
          {!isHost && showInvalid && <button disabled={busy} onClick={() => c.startGame()}>Thử bắt đầu (không phải host)</button>}
        </div>
      )}
      {v.phase === 'NIGHT' && alive && (
        <div className="hint-row">
          {kind ? (chosen ? <>Đã chọn {KIND[kind].verb} <b>{nameOf(chosen)}</b> (có thể đổi)</> : <>Chọn người để {KIND[kind].verb}</>) : <span className="muted">Dân làng ngủ, chờ trời sáng…</span>}
        </div>
      )}
      {v.phase === 'DAY' && alive && <div className="hint-row">{chosen ? <>Đã bỏ phiếu treo <b>{nameOf(chosen)}</b> (có thể đổi)</> : 'Bỏ phiếu treo cổ một người'}</div>}

      <ul className="plist">
        {v.players.map((p) => {
          const r = p.role ?? (p.playerId === s.playerId ? role : wolves?.includes(p.playerId) ? 'WOLF' : null);
          return (
            <li key={p.playerId} className={`${p.alive ? '' : 'dead'} ${chosen === p.playerId ? 'chosen' : ''}`}>
              <span className="pl-name">
                {p.alive ? '🙂' : '☠'} {p.name}
                {p.playerId === s.playerId && <span className="muted"> (bạn)</span>}
                {p.playerId === v.hostId && ' 👑'}
              </span>
              {r && <span className="mini-role">{ROLE[r]?.icon} {ROLE[r]?.label}</span>}
              {votes.get(p.playerId) ? <span className="votes">{votes.get(p.playerId)} phiếu</span> : null}
              <span className="grow" />
              {action(p.playerId, p.alive, p.name)}
            </li>
          );
        })}
      </ul>
      <Private s={s} nameOf={nameOf} role={role} />
    </div>
  );
}

function Private({ s, nameOf, role }: { s: PlayerSnapshot; nameOf: (id: unknown) => string; role: string | null }) {
  const seer = s.events.filter((e) => e.name === 'SeerResult');
  const nightStart = [...s.events].reverse().find((e) => e.name === 'PhaseStarted')?.offset ?? 0;
  const wolfActs = s.events.filter((e) => e.name === 'WolfAction' && e.offset > nightStart);
  if (seer.length === 0 && (role !== 'WOLF' || wolfActs.length === 0)) return null;
  return (
    <div className="private">
      <div className="muted small">🔒 Chỉ bạn thấy</div>
      {seer.map((e) => (
        <div key={e.offset}>🔮 {nameOf(e.data.targetId)} {e.data.isWolf ? <b className="warn">là SÓI</b> : 'không phải Sói'}</div>
      ))}
      {role === 'WOLF' && wolfActs.map((e) => <div key={e.offset}>🐺 {nameOf(e.data.actorId)} chọn cắn {nameOf(e.data.targetId)}</div>)}
    </div>
  );
}

function Countdown({ s, v }: { s: PlayerSnapshot; v: View }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  if (!s.phaseStartedAt || !v.deadlineMs) return null;
  const left = Math.max(0, Math.ceil((v.deadlineMs - (now - s.phaseStartedAt)) / 1000));
  return <span className={`badge ${left <= 5 ? 'badge-hot' : ''}`} title="Đồng hồ tham khảo; GM quyết định khi đóng pha (ADR-04)">⏱ {left}s</span>;
}

function lastData(events: WireEvent[], name: string): Record<string, unknown> | undefined {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].name === name) return events[i].data;
  return undefined;
}

export function describe(e: WireEvent, nameOf: (id: unknown) => string): string {
  const d = e.data;
  switch (e.name) {
    case 'PlayerJoined': return `${String(d.name)} vào phòng`;
    case 'RoleAssigned': return `Vai của bạn: ${ROLE[String(d.role)]?.label ?? String(d.role)}`;
    case 'WolfTeam': return `Bầy Sói: ${(d.wolves as string[]).map(nameOf).join(', ')}`;
    case 'WolfAction': return `[Sói] ${nameOf(d.actorId)} chọn cắn ${nameOf(d.targetId)}`;
    case 'PhaseStarted': return `Bắt đầu ${PHASE[String(d.phase)]} ${String(d.round)} (${Number(d.deadlineMs) / 1000}s)`;
    case 'PhaseClosed': return `Đóng ${PHASE[String(d.phase)]} ${String(d.round)}: ${d.reason === 'all' ? 'mọi người đã hành động' : 'hết giờ'}`;
    case 'NightResult': return (d.deaths as string[]).length ? `Đêm qua chết: ${(d.deaths as string[]).map(nameOf).join(', ')}` : 'Đêm qua không ai chết';
    case 'SeerResult': return `[Tiên tri] ${nameOf(d.targetId)} ${d.isWolf ? 'LÀ Sói' : 'không phải Sói'}`;
    case 'VoteCast': return `${nameOf(d.voterId)} bỏ phiếu treo ${nameOf(d.targetId)}`;
    case 'VoteTallied': return d.hanged ? `Kết quả: treo ${nameOf(d.hanged)}` : 'Kết quả: hoà / không ai bị treo';
    case 'GameEnded': return `Kết thúc: ${TEAM[String(d.winner)] ?? String(d.winner)}`;
    default: return `${e.name} ${JSON.stringify(d)}`;
  }
}
