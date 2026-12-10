# 08. Giao thức

## 8.1 Lớp RPC giữa node (M1, Ch2)

| Mục | Quyết định |
|---|---|
| Transport | TCP qua `net`; mỗi node giữ 1 kết nối ra tới từng peer (mỗi cặp có 2 kết nối, mỗi phía mở 1), tự nối lại với backoff 100 ms → 1 s |
| Framing | `[uint32 big-endian: độ dài N][N byte JSON UTF-8]`; giới hạn 4 MB/frame |
| Marshalling | JSON + kiểm tra schema (class-validator / hàm kiểm tay) |
| Stub / skeleton | `ElectionStub`, `ReplicationStub`, `ForwardStub` đóng gói; `RpcServer.register(type, handler)` mở gói và gọi hàm |
| Kiểu gọi | sync RPC (RequestVote, AppendEntries — chờ reply có timeout); async RPC trả Promise (Forward). Ở tầng RPC không có lời gọi one-way (tầng transport bên dưới vẫn là gửi một chiều): heartbeat là AppendEntries rỗng và vẫn có reply (check-quorum, commit cần) |
| Ngữ nghĩa | client retry cùng requestId → at-least-once; GM dedup theo bảng trong log → exactly-once |
| Binding | Không registry; địa chỉ cố định trong `config/cluster.json`; node nào cũng trả lời `WhoIsGM` |

### Envelope

```ts
interface Envelope<P = unknown> {
  type: MessageType;   // 'RequestVote' | 'RequestVoteReply' | 'AppendEntries' | ...
  term: number;        // term của người gửi — fencing token
  lamport: number;     // Lamport clock người gửi (sau tick)
  senderId: number;    // nodeId
  requestId: string;   // `${senderId}-${incarnation}-${seq}`, dùng ghép reply (xem dưới)
  replyTo?: string;    // requestId của request (chỉ có ở reply)
  vclock?: number[];   // (Could) vector clock
  payload: P;
}
```

**`requestId` của RPC giữa node** có dạng `${senderId}-${incarnation}-${seq}`:
`incarnation` là thời điểm tiến trình khởi động (base 36), `seq` tăng dần trong một lần chạy. Request (RpcClient)
và reply (RpcServer) của một node lấy chung một dãy `seq` (một `RequestIds` cho mỗi node), nên mọi envelope node đó
gửi đều có `requestId` riêng. Nhờ có `incarnation`,
một reply muộn gửi cho lần chạy **trước** của node (trước khi restart) không khớp nhầm với request mới có cùng `seq`.
`requestId` của **lệnh client** (Forward, `ProposedEntry.requestId`) là chuyện khác: client tự đặt và giữ nguyên
khi retry, GM dedup theo nó (docs/05).

**Quy tắc term (FR-M3-05), áp dụng ở RpcServer trước khi gọi handler:**
- Chỉ các message mang quyết định gắn với term mới bị **fence**: `RequestVote`, `AppendEntries`, `StatsPrepare`,
  `StatsDecision`. Nếu `env.term < currentTerm` thì handler không chạy. RequestVote/AppendEntries nhận ngay reply
  có `Envelope.term = currentTerm` và payload `{granted: false}` / `{success: false, lastOffset: 0}`: term nằm ở
  `Envelope.term` của reply, **không** nằm trong payload. Stats* từ GM cũ thì bị bỏ, không reply.
- `Forward` và `WhoIsGM` **không** bị fence: chúng không mang quyết định theo term, và node có term cũ vẫn phải
  forward được lệnh và hỏi được GM. GM tự kiểm vai trò của mình khi `propose` (ADR-18).
- `env.term > currentTerm` (ở **mọi** loại message, kể cả reply, reply muộn và reply của `notify`) →
  `currentTerm = env.term; votedFor = null; fsync; role = Backup`, rồi mới xử lý tiếp. RequestVote/AppendEntries được
  quyết định trong cùng một bước khoá term, nên term ghi trong reply là term lúc quyết định.
- Request thuộc loại chưa `register` handler thì bị bỏ ngay, trước cả bước Lamport và term. Giả định: `startCore`
  đăng ký đủ handler cho mọi loại request trên mọi node.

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

Khi nhận `join`, socket vào room `game` **trước** khi gửi lệnh đi, để người vừa join cũng nhận
`PlayerJoined` của chính mình (room `game` là công khai).

### Lý do lỗi trong ack (`{ok:false, reason}`)

Node **không bao giờ** trả `ok:true` khi chưa chắc lệnh đã apply. Các lý do:

| reason | Nghĩa | Client nên làm |
|---|---|---|
| luật game (`STALE`, `WRONG_PHASE`, `PHASE_CLOSED`, `NOT_ALIVE`, `WRONG_ROLE`, `BAD_TARGET`, `SAME_PROTECT_TWICE`, `ROOM_FULL`, `GAME_STARTED`, `NOT_HOST`, `NOT_ENOUGH_PLAYERS`) | `apply` đã commit lệnh nhưng trả `Rejected` (docs/06 §6.4) | Báo người chơi, không gửi lại |
| `BAD_REQUEST` | Payload sai kiểu (thiếu `targetId`, `kind` lạ…) | Sửa lệnh |
| `BAD_TOKEN` | `sha256(token)` không khớp `tokenHash` | Không gửi lại |
| `TIMEOUT` | Trong 5 s không tìm được GM sẵn sàng (node cửa ngõ tự thử lại `NOT_LEADER`/`NOT_READY` mỗi 200 ms, ADR-05), hoặc đã commit nhưng node chưa apply tới offset | **Tạm thời**: gửi lại cùng `requestId` (dedup bảo đảm không trùng) |
| `NO_RESULT` | Đã apply tới offset nhưng không thấy kết quả theo `requestId` | **Tạm thời**: gửi lại cùng `requestId` |
| `JOIN_LOST` | Join được thử lại ở node khác; GM trả kết quả của lần thử trước nên node này không có token tương ứng | Join lại với `requestId` mới |

Client CLI (`scripts/client-session.ts`) giữ lệnh trong `pending` khi gặp lý do tạm thời
(`TIMEOUT`, `NOT_LEADER`, `NOT_READY`, `NO_RESULT`) và gửi lại sau khi resume.

### Giới hạn của join và resume

- Cache join theo `requestId` chỉ nằm trong **một node**: chỉ giữ join đang chạy hoặc đã thành công
  (lỗi thì xoá để lần thử sau chạy thật), tối đa 1000 mục. `playerId`/`token` sinh ở node cửa ngõ và
  token thô không vào log (ADR-06), nên node khác không trả lại được token cũ → `JOIN_LOST`. Lần thử
  trước có thể để lại một người chơi "ma" trong phòng chờ.
- History sự kiện để resume chỉ có sự kiện **sau** snapshot nếu node khởi động lại từ snapshot
  (snapshot lưu state, không lưu sự kiện). Client vẫn xem được trạng thái hiện tại bằng lệnh `state`.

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
| GET | `/log?from=0` | — | `{entries:[{nodeId, lamport, offset, term, type, requestId?, clientId?, payload}]}`: các entry **đã commit** node thấy từ lúc khởi động (tối đa 10 000), dùng cho `LogMerger`. Entry không có `lamport` lấy lamport hiện tại của node |
| POST | `/fault/kill` | — | `process.exit(1)` sau 50 ms |
| POST | `/fault/kill-after` | `{entryType}` | Chết ngay sau khi GM append entry loại này (demo NFR-CON-05). **Gần đúng**: bọc `actionLog.propose`, gọi propose thật rồi `exit(1)` trong cùng tick nếu loại entry khớp và node là GM đã sẵn sàng. Nếu AppendEntries đã kịp gửi đi thì entry vẫn có thể tới đa số; phục hồi vẫn đúng |
| POST | `/fault/pause` | `{seconds}` | Ngừng gửi/nhận mọi message nút-nút (giả GC pause) |
| POST | `/fault/drop` | `{pct}` | Bỏ ngẫu nhiên pct% message |
| POST | `/fault/delay` | `{ms}` | Trễ mọi message |
| POST | `/fault/partition` | `{reachable: number[]}` | Chỉ nói chuyện với các node trong danh sách |
| POST | `/fault/heal` | — | Xoá mọi quy tắc lỗi, kể cả công tắc `kill-after` |

Body sai → HTTP 400: `pct` trong 0..100, `ms` trong 0..60000, `seconds` trong (0, 3600], `reachable` là
mảng node id, `entryType` là tên một kiểu entry.

Partition đối xứng: admin CLI gọi `/fault/partition` trên **mọi** node, mỗi node nhận nhóm của nó; node
không nằm trong nhóm nào bị cô lập. Admin CLI nhận đích `gm` (`kill gm`, `kill-after gm NightResolved`, …):
CLI hỏi `/status` mọi node và chọn node có role GM với term cao nhất.
