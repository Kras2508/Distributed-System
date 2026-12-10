# 05. Mô hình dữ liệu và lưu trữ

**Nguồn sự thật duy nhất là `log.jsonl`.** Trạng thái game, bảng dedup, bảng clientSeq đều dựng lại
được bằng cách replay log. Không có database; "DB" của WolfNet là log nhân bản + snapshot.
File `wal.jsonl` của v1 bị bỏ vì log đã là WAL.

## 5.1 File trên đĩa

```
data/node-<id>/
  log.jsonl       # mỗi dòng một LOG_ENTRY; append-only, có thể bị cắt đuôi khi xung đột
  meta.json       # {currentTerm, votedFor, commitOffset}
  snapshot.json   # snapshot gần nhất (cuối mỗi pha)
config/cluster.json   # danh sách node cố định
```

| Dữ liệu | Nơi sống | Quy tắc ghi |
|---|---|---|
| LOG_ENTRY | File | `appendFile` + `fsync` trước AppendAck / ACK; cắt đuôi khi không khớp (prevTerm, prevOffset) bằng cách ghi lại file tạm rồi `rename` |
| NODE_META | File | Ghi file tạm, `fsync`, `rename` trước khi trả lời RequestVote; `currentTerm` không bao giờ giảm |
| SNAPSHOT | File | Ghi file tạm rồi `rename` (nguyên tử) |
| GAME / PLAYER / ACTION / VOTE | Bộ nhớ | Dựng từ log, không ghi riêng |
| PROCESSED_REQUEST | Bộ nhớ (trong `GameState`) | Dựng từ log → sống sót khi đổi GM |
| CLIENT_SEQ | Bộ nhớ (trong `GameState`) | Dựng từ log |
| CLUSTER_MEMBER | Cấu hình + bộ nhớ | `status` không lưu đĩa |
| EVENT_HISTORY | Bộ nhớ của node cửa ngõ | Dựng từ log; dùng cho Resume |

## 5.2 ERD (dữ liệu bền + dữ liệu dựng từ log)

![Dữ liệu bền trên đĩa](diagrams/png/05a-du-lieu-ben.png)

<sub>Nguồn PlantUML: [diagrams/05a-du-lieu-ben.puml](diagrams/05a-du-lieu-ben.puml)</sub>

![View dựng từ log: ván chơi](diagrams/png/05b-view-van-choi.png)

<sub>Nguồn PlantUML: [diagrams/05b-view-van-choi.puml](diagrams/05b-view-van-choi.puml)</sub>

![View dựng từ log: vòng chơi](diagrams/png/05c-view-vong-choi.png)

<sub>Nguồn PlantUML: [diagrams/05c-view-vong-choi.puml](diagrams/05c-view-vong-choi.puml)</sub>

> ROUND, NIGHT_ACTION, VOTE... không phải bảng thật mà là **view** trên log: mỗi bản ghi chính là một
> `LOG_ENTRY` với `type` tương ứng. Hình trên giúp đọc quan hệ khi viết báo cáo.

## 5.3 Các loại entry

| type | Ai propose | payload | Khi apply |
|---|---|---|---|
| `NoOp` | GM mới | `{}` | Không đổi state game; commit nó commit luôn entry term cũ |
| `PlayerJoined` | Node cửa ngõ (forward) | `{playerId, name, tokenHash}` | Thêm player; người đầu tiên là host |
| `GameStarted` | Node cửa ngõ (forward khi host gửi `start`; seed sinh ở đây, trước khi append) | `{seed, requestedBy}` | Kiểm `requestedBy` là host và đủ người; chia vai bằng `RoleAssigner.assign(sortedPlayerIds, seed)`. Pha **vẫn là `LOBBY`** |
| `PhaseStarted` | GM (PhaseController) | `{phase, round, deadlineMs}` | Mở pha, xoá `nightActions`/`votes`. Chỉ nhận đêm 1 (sau `GameStarted`), ngày cùng round (sau `NightResolved`) hoặc đêm kế (sau `VoteTallied`); sai thứ tự thì **bỏ qua** (idempotent) |
| `NightAction` | Client (forward) | `{kind, targetId}` | Ghi đè hành động cũ cùng actor |
| `CastVote` | Client (forward) | `{targetId}` | Ghi đè phiếu cũ cùng voter |
| `PhaseClosed` | GM (PhaseController) | `{phase, round, reason}` | Khoá pha; entry hành động sau đó bị `Rejected(PHASE_CLOSED)` |
| `NightResolved` | GM (PhaseController) | `{round, deaths[], seerResult}` | Đánh dấu chết; lần thứ hai cùng round bị bỏ qua |
| `VoteTallied` | GM (PhaseController) | `{round, hanged, counts}` | Đánh dấu chết; lần thứ hai cùng round bị bỏ qua |
| `GameEnded` | GM (PhaseController) | `{winner}` | phase = ENDED; công khai mọi vai |
| `StatsTxDecision` (Could) | GM | `{txId, decision}` | Ghi quyết định 2PC |

### Ví dụ một dòng `log.jsonl`

```json
{"term":2,"offset":44,"type":"CastVote","requestId":"p7-12","clientId":"p7","clientSeq":12,"payload":{"targetId":"p3"},"lamport":918}
```

### Ví dụ `meta.json`

```json
{"currentTerm":2,"votedFor":4,"commitOffset":44}
```

## 5.4 Kiểm tra tính nhất quán

- `stateHash = sha256(canonicalJson(GameState))`, với `canonicalJson` sắp key object theo thứ tự chữ cái
  và bọc `Map`/`Set` kèm tên kiểu để khôi phục đúng kiểu khi đọc snapshot:
  `Map` → `{"__type":"Map","entries":[[k,v],…]}` (sắp theo key), `Set` → `{"__type":"Set","values":[…]}`
  (sắp theo phần tử). Mọi node tại cùng `commitOffset` phải có cùng hash (NFR-CON-04).

  ```json
  {"players":{"__type":"Map","entries":[["p1",{"alive":true,"name":"An"}]]},"resolvedNightRounds":{"__type":"Set","values":[1]}}
  ```

- Snapshot: `SnapshotData.state` là **chuỗi** canonical JSON ở trên (core không cần biết kiểu
  `GameState`), `stateHash = sha256(state)`. Khi khởi động, `GameNode.attach` **từ chối khởi động** nếu
  `state` không phải chuỗi hoặc hash không khớp. Core giao lại cả log từ offset 1, còn `GameNode` tự bỏ
  các entry có offset ≤ `lastIncludedOffset` vì đã nằm trong snapshot, nên snapshot sai sẽ không bao giờ được
  log sửa lại và state lệch mà không ai biết.
- `apply` **không** được đọc `Date.now()`, `Math.random()`, biến môi trường hay thứ tự duyệt `Map`
  không xác định. Mọi ngẫu nhiên lấy từ `seed`; mọi thời gian lấy từ offset.
