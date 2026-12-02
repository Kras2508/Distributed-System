# 08. Giao thức

## 8.1 Lớp RPC giữa node (M1, Ch2)

| Mục | Quyết định |
|---|---|
| Transport | TCP qua `net`; mỗi cặp node giữ 1 kết nối, tự nối lại với backoff 100 ms → 1 s |
| Framing | `[uint32 big-endian: độ dài N][N byte JSON UTF-8]`; giới hạn 4 MB/frame |
| Marshalling | JSON + kiểm tra schema (class-validator / hàm kiểm tay) |
| Stub / skeleton | `ElectionStub`, `ReplicationStub`, `ForwardStub` đóng gói; `RpcServer.register(type, handler)` mở gói và gọi hàm |
| Kiểu gọi | sync RPC (RequestVote, AppendEntries — chờ reply có timeout); async RPC trả Promise (Forward); one-way (heartbeat khi không có entry) |
| Ngữ nghĩa | client retry cùng requestId → at-least-once; GM dedup theo bảng trong log → exactly-once |
| Binding | Không registry; địa chỉ cố định trong `config/cluster.json`; node nào cũng trả lời `WhoIsGM` |

### Envelope

```ts
interface Envelope<P = unknown> {
  type: MessageType;   // 'RequestVote' | 'RequestVoteReply' | 'AppendEntries' | ...
  term: number;        // term của người gửi — fencing token
  lamport: number;     // Lamport clock người gửi (sau tick)
  senderId: number;    // nodeId
  requestId: string;   // `${senderId}-${counter}`, dùng ghép reply
  replyTo?: string;    // requestId của request (chỉ có ở reply)
  vclock?: number[];   // (Could) vector clock
  payload: P;
}
```

**Quy tắc term (FR-M3-05), áp dụng ở RpcServer trước khi gọi handler:**
- `env.term < currentTerm` → trả reply `{success/granted: false, term: currentTerm}` ngay.
- `env.term > currentTerm` → `currentTerm = env.term; votedFor = null; fsync; role = Backup`, rồi xử lý tiếp.

### Message giữa node

| type | Hướng | payload | reply |
|---|---|---|---|
| `RequestVote` | Candidate → tất cả | `{candidateId, lastLogTerm, lastLogOffset}` | `RequestVoteReply {granted}` |
| `AppendEntries` | GM → Backup | `{leaderId, prevTerm, prevOffset, entries: LogEntry[], commitOffset}` | `AppendEntriesReply {success, lastOffset, conflictOffset?, conflictTerm?}` |
| `Forward` | Node cửa ngõ → GM | `ProposedEntry` | `ForwardReply {ok, offset?, reason?, leaderId?}` |
| `WhoIsGM` | Bất kỳ → bất kỳ | `{}` | `WhoIsGMReply {leaderId, term}` |
| `StatsPrepare` / `StatsDecision` | GM → Stats (Could) | `{txId, result}` / `{txId, decision}` | `{vote}` / `{ack}` |

`ForwardReply.reason` ∈ `NOT_LEADER | NOT_READY (chờ NoOp) | DUPLICATE (kèm offset cũ) | REJECTED:<code>`.

### Quy tắc xử lý AppendEntries ở Backup

1. Term cũ → từ chối.
2. Reset election timer, ghi nhớ `leaderId`.
3. Nếu `prevOffset > lastOffset` → từ chối, `conflictOffset = lastOffset + 1`.
4. Nếu `termAt(prevOffset) ≠ prevTerm` → từ chối, `conflictTerm = termAt(prevOffset)`,
   `conflictOffset = offset đầu tiên mang conflictTerm`.
5. Với từng entry mới: nếu cùng offset khác term → `truncateFrom(offset)`; chưa có → append.
6. fsync; `commitOffset = min(leaderCommit, offset entry mới cuối)`; apply tới `commitOffset`.
7. Trả `{success: true, lastOffset}`.

### Quy tắc commit ở GM

`commitOffset = max k` sao cho `log[k].term == currentTerm` và `|{i : matchOffset[i] ≥ k}| ≥ 3` (tính cả GM).

## 8.2 API WebSocket client ↔ node (M8)

Socket.IO namespace `/game`. Mọi lệnh có `requestId` (`${playerId|tempId}-${seq}`) và `clientSeq`
tăng dần; mọi lệnh sau `join` có `token`. Server trả bằng callback ack của Socket.IO.

### Client → node

| event | payload | ack |
|---|---|---|
| `join` | `{name, requestId, clientSeq}` | `{ok, playerId, token, offset}` |
| `start` | `{playerId, token, requestId, clientSeq}` | `{ok, offset} \| {ok:false, reason}` |
| `nightAction` | `{playerId, token, kind, targetId, requestId, clientSeq}` | như trên |
| `castVote` | `{playerId, token, targetId, requestId, clientSeq}` | như trên |
| `resume` | `{playerId, token, lastOffset}` | `{ok, missed: Event[]}` |
| `state` | `{playerId, token}` | ảnh chụp trạng thái công khai + vai của chính mình |

### Node → client (`event`)

```ts
interface ClientEvent { offset: number; topic: 'game' | 'wolves' | `player:${string}`; name: string; data: unknown }
```

| topic | name | data |
|---|---|---|
| `game` | `PlayerJoined` | `{playerId, name}` |
| `game` | `PhaseStarted` | `{phase, round, deadlineMs}` |
| `game` | `PhaseClosed` | `{phase, round, reason}` |
| `game` | `NightResult` | `{deaths: playerId[]}` |
| `game` | `VoteCast` | `{voterId, targetId}` |
| `game` | `VoteTallied` | `{hanged, counts}` |
| `game` | `GameEnded` | `{winner, roles}` (công khai vai lúc này) |
| `player:<id>` | `RoleAssigned` | `{role}` |
| `player:<id>` | `SeerResult` | `{targetId, isWolf}` |
| `wolves` | `WolfTeam` / `WolfAction` | `{wolves: playerId[]}` / `{actorId, targetId}` |
| `game` | `ClusterStatus` | `{status: 'ok' \| 'waiting'}` khi node không có GM |

**Không bao giờ** gửi vai của người còn sống trên topic `game` (NFR-SEC-01).

## 8.3 HTTP admin (M9)

| Method | Path | Body | Tác dụng |
|---|---|---|---|
| GET | `/status` | — | `{nodeId, role, term, leaderId, lastOffset, commitOffset, lastApplied, stateHash}` |
| GET | `/log?from=0` | — | Dòng log sự kiện có lamport (cho công cụ gộp) |
| POST | `/fault/kill` | — | `process.exit(1)` sau 50 ms |
| POST | `/fault/kill-after` | `{entryType}` | Chết ngay sau khi GM append entry loại này, trước khi nó tới đa số (demo NFR-CON-05) |
| POST | `/fault/pause` | `{seconds}` | Ngừng gửi/nhận mọi message nút-nút (giả GC pause) |
| POST | `/fault/drop` | `{pct}` | Bỏ ngẫu nhiên pct% message |
| POST | `/fault/delay` | `{ms}` | Trễ mọi message |
| POST | `/fault/partition` | `{reachable: number[]}` | Chỉ nói chuyện với các node trong danh sách |
| POST | `/fault/heal` | — | Xoá mọi quy tắc lỗi |

Partition đối xứng: admin CLI gọi `/fault/partition` trên **mọi** node, mỗi node nhận nhóm của nó.
