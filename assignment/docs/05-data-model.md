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

```mermaid
erDiagram
  CLUSTER_MEMBER ||--|| NODE_META : "có"
  CLUSTER_MEMBER ||--o{ LOG_ENTRY : "giữ bản sao"
  CLUSTER_MEMBER ||--o| SNAPSHOT : "giữ"
  LOG_ENTRY }o--|| GAME : "thuộc"
  GAME ||--o{ PLAYER : "có"
  GAME ||--o{ ROUND : "gồm"
  ROUND ||--o{ NIGHT_ACTION : "nhận"
  ROUND ||--o| NIGHT_RESULT : "kết thúc đêm bằng"
  ROUND ||--o{ VOTE : "nhận"
  ROUND ||--o| VOTE_TALLY : "kết thúc ngày bằng"
  PLAYER ||--o{ NIGHT_ACTION : "thực hiện"
  PLAYER ||--o{ VOTE : "bỏ"
  PLAYER ||--o{ PROCESSED_REQUEST : "gửi"
  PLAYER ||--|| CLIENT_SEQ : "có"
  LOG_ENTRY ||--o| PROCESSED_REQUEST : "sinh ra"
  GAME ||--o| STATS_TX : "ghi kết quả (Could)"

  CLUSTER_MEMBER {
    int nodeId PK
    string host
    int wsPort
    int rpcPort
    int adminPort
    string status "alive | suspected (bộ nhớ)"
  }
  NODE_META {
    int nodeId PK,FK
    int currentTerm "không giảm"
    int votedFor "null | nodeId"
    int commitOffset
  }
  LOG_ENTRY {
    int offset PK "1, 2, 3 ..."
    int term "term của GM đã append"
    string type "EntryType"
    string requestId "nullable, unique"
    string clientId "= playerId"
    int clientSeq
    json payload
    int lamport "quan sát"
  }
  SNAPSHOT {
    int lastIncludedOffset
    int lastIncludedTerm
    json state "GameState"
    string stateHash "sha256"
  }
  GAME {
    string gameId PK
    string phase "LOBBY | NIGHT | DAY | ENDED"
    int round
    int seed
    string hostId FK
    string winner "nullable"
  }
  PLAYER {
    string playerId PK
    string gameId FK
    string name
    string tokenHash "sha256(token)"
    string role "WOLF | GUARD | SEER | VILLAGER"
    bool alive
    int joinedOffset
  }
  ROUND {
    int round PK
    string phase PK
    int startedOffset "offset PhaseStarted"
    int closedOffset "offset PhaseClosed"
    int deadlineMs
    string closeReason "all | timeout"
  }
  NIGHT_ACTION {
    int offset PK
    string actorId FK
    string kind "kill | protect | inspect"
    string targetId FK
  }
  NIGHT_RESULT {
    int offset PK
    int round FK
    json deaths "playerId[]"
    json seerResult "targetId, isWolf"
  }
  VOTE {
    int offset PK
    string voterId FK
    string targetId FK
  }
  VOTE_TALLY {
    int offset PK
    int round FK
    string hanged "nullable"
    json counts
  }
  PROCESSED_REQUEST {
    string requestId PK
    int offset
    json result "ok | rejected + reason"
  }
  CLIENT_SEQ {
    string clientId PK
    int maxCommittedSeq
  }
  STATS_TX {
    string txId PK
    string gameId FK
    string decision "COMMIT | ABORT"
  }
```

> ROUND, NIGHT_ACTION, VOTE... không phải bảng thật mà là **view** trên log: mỗi bản ghi chính là một
> `LOG_ENTRY` với `type` tương ứng. Hình trên giúp đọc quan hệ khi viết báo cáo.

## 5.3 Các loại entry

| type | Ai propose | payload | Khi apply |
|---|---|---|---|
| `NoOp` | GM mới | `{}` | Không đổi state game; commit nó commit luôn entry term cũ |
| `PlayerJoined` | Node cửa ngõ (forward) | `{playerId, name, tokenHash}` | Thêm player; người đầu tiên là host |
| `GameStarted` | GM (khi host gửi `start`) | `{seed}` | Chia vai bằng `RoleAssigner.assign(sortedPlayerIds, seed)` |
| `PhaseStarted` | GM | `{phase, round, deadlineMs}` | Mở pha, xoá `nightActions`/`votes` |
| `NightAction` | Client (forward) | `{kind, targetId}` | Ghi đè hành động cũ cùng actor |
| `CastVote` | Client (forward) | `{targetId}` | Ghi đè phiếu cũ cùng voter |
| `PhaseClosed` | GM (PhaseController) | `{phase, round, reason}` | Khoá pha; entry hành động sau đó bị `Rejected(PHASE_CLOSED)` |
| `NightResolved` | GM | `{round, deaths[], seerResult}` | Đánh dấu chết; lần thứ hai cùng round bị bỏ qua |
| `VoteTallied` | GM | `{round, hanged, counts}` | Đánh dấu chết; lần thứ hai cùng round bị bỏ qua |
| `GameEnded` | GM | `{winner}` | phase = ENDED; công khai mọi vai |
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

- `stateHash = sha256(canonicalJson(GameState))`, với `canonicalJson` sắp key theo thứ tự chữ cái và
  chuyển `Map` thành mảng đã sắp. Mọi node tại cùng `commitOffset` phải có cùng hash (NFR-CON-04).
- `apply` **không** được đọc `Date.now()`, `Math.random()`, biến môi trường hay thứ tự duyệt `Map`
  không xác định. Mọi ngẫu nhiên lấy từ `seed`; mọi thời gian lấy từ offset.
