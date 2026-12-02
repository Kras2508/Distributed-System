# 07. Sequence diagram và activity

Cụm 5 node, quorum = 3 (tính cả GM). Mọi diagram là Mermaid, dán thẳng vào báo cáo.

| # | Kịch bản | Problem | Người demo |
|---|---|---|---|
| 7.1 | Tham gia phòng, bắt đầu ván, nhận vai | P5, SEC | Kras |
| 7.2 | Bỏ phiếu bình thường | P7, P9 | Kras |
| 7.3 | Đêm có barrier, GM chết trước khi commit kết quả | P6, P8 | Kras |
| 7.4 | GM chết và bầu GM mới | P1, P2, P3, P5 | Qbao |
| 7.5 | Retry trùng qua hai GM | P7 | Kras |
| 7.6 | Chia mạng 2–3, GM cũ quay lại | P4 | Qbao |
| 7.7 | Hai candidate cùng term (phản ví dụ v1) | P3, P4 | Qbao |
| 7.8 | Client mất node cửa ngõ, Resume | P1, P7 | Kras |
| 7.9 | Node khởi động lại: snapshot + replay + bù log | P5 | Qbao |
| 7.10 | Ghi kết quả ván bằng 2PC (Could) | Ch7 | Kras |

## 7.1 Tham gia phòng, bắt đầu ván, nhận vai

```mermaid
sequenceDiagram
  autonumber
  participant C as Client (An)
  participant N2 as Node 2 (cửa ngõ)
  participant GM as GM (node 5)
  participant B as Backup 1, 3, 4
  C->>N2: join {name: "An", requestId, clientSeq 1}
  N2->>N2: sinh playerId p1, token (128 bit), tokenHash
  N2->>GM: Forward(PlayerJoined{p1, "An", tokenHash})
  GM->>GM: append offset 3
  par replicate
    GM->>B: AppendEntries [3]
  and
    GM->>N2: AppendEntries [3]
  end
  B-->>GM: AppendAck {3}
  GM->>GM: đa số → commit 3, apply
  GM-->>N2: ForwardReply {offset 3}
  N2->>N2: chờ lastApplied ≥ 3
  N2-->>C: joined {playerId p1, token, offset 3}
  Note over C,B: ... thêm 4 người khác ...
  C->>N2: start {requestId, clientSeq 2, token}
  N2->>GM: Forward(start)
  GM->>GM: sinh seed, append GameStarted{seed} (offset 9) + PhaseStarted{Night,1} (offset 10)
  GM->>B: AppendEntries [9, 10]
  B-->>GM: AppendAck {10}
  Note over N2,B: mọi node apply: RoleAssigner(sortedIds, seed) → cùng bảng vai
  N2-->>C: player:p1 → {role: SEER}
  N2-->>C: game → {PhaseStarted Night 1, offset 10}
```

## 7.2 Bỏ phiếu bình thường (P7, P9)

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant N2 as Node 2 (cửa ngõ)
  participant GM as GM (node 5, term 1)
  participant B as Backup 1, 3, 4
  C->>N2: castVote {requestId, clientSeq, token, target}
  N2->>N2: verify token
  N2->>GM: Forward(CastVote)
  GM->>GM: dedup requestId, clientSeq, append offset 42, fsync
  GM->>B: AppendEntries {term 1, prev (1,41), [42], commit 41}
  GM->>N2: AppendEntries {term 1, prev (1,41), [42], commit 41}
  B-->>GM: AppendAck {42} (2 node)
  GM->>GM: 3/5 có offset 42 → commitOffset = 42, apply
  GM-->>N2: ForwardReply {requestId, offset 42, result ok}
  Note over N2: chờ lastApplied ≥ 42 (heartbeat kế mang commit 42)
  N2-->>C: ack ok + sự kiện VoteCast (offset 42)
```

## 7.3 Đêm có barrier, GM chết trước khi commit kết quả (P6, P8)

```mermaid
sequenceDiagram
  autonumber
  participant W as Sói
  participant G as Bảo vệ
  participant S as Tiên tri
  participant GW as Node cửa ngõ
  participant GM5 as GM cũ (node 5)
  participant N4 as Node 4 (GM mới)
  par gửi bất đồng bộ
    W-)GW: nightAction kill(An)
  and
    G-)GW: nightAction protect(An)
  and
    S-)GW: nightAction inspect(Bình)
  end
  GW->>GM5: Forward × 3
  Note over GM5: mỗi action là một entry (offset 50, 51, 52), commit qua quorum.<br/>Thứ tự giữa chúng không quan trọng: hành động đêm giao hoán
  GM5->>GM5: đủ 3 vai còn sống → append PhaseClosed{all} (53), commit
  GM5->>GM5: NightResolver(entries < 53) → append NightResolved (54)
  Note over GM5: crash trước khi entry 54 tới đa số
  Note over N4: thắng bầu cử term 2 (7.4), append NoOp (54, term 2) và commit
  N4->>N4: PhaseController.onBecameLeader(): có PhaseClosed 53, chưa có NightResolved đã commit
  N4->>N4: NightResolver(entries < 53) → cùng kết quả: An sống
  N4->>N4: append + commit NightResolved (term 2), rồi PhaseStarted{Day, 1}
  N4-)GW: commitOffset mới
  GW-)S: player:Tiên tri → Bình là Dân
  GW-)W: game → "Đêm qua không ai chết"
```

> Nếu entry 54 của GM cũ đã tới đa số thì luật bầu cử bảo đảm GM mới có nó; NoOp commit sẽ commit luôn
> entry 54, PhaseController thấy đã có `NightResolved` nên không propose thêm. Apply còn bỏ qua
> `NightResolved` thứ hai cùng round (phòng thủ thêm, xem ADR-03).

## 7.4 GM chết và bầu GM mới (P1, P2, P3, P5)

```mermaid
sequenceDiagram
  autonumber
  participant GM5 as Node 5 (GM, term 1)
  participant N4 as Node 4
  participant N3 as Node 3
  participant N12 as Node 1, 2
  GM5-xN4: heartbeat (node 5 crash)
  Note over N4: hết election timeout ngẫu nhiên (sớm nhất)
  N4->>N4: term = 2, votedFor = 4, fsync meta.json
  N4->>N3: RequestVote {term 2, lastLog (1,42)}
  N4->>N12: RequestVote {term 2, lastLog (1,42)}
  N3->>N3: term 2 > 1, chưa bầu, log N4 ≥ log mình → votedFor = 4, fsync
  N3-->>N4: granted
  N12-->>N4: granted
  Note over N4: 4/5 phiếu ≥ 3 → GM term 2
  N4->>N3: AppendEntries {term 2, prev (1,42), [NoOp 43]}
  N4->>N12: AppendEntries {term 2, prev (1,42), [NoOp 43]}
  N3-->>N4: AppendAck {43}
  N12-->>N4: AppendAck {43}
  Note over N4: NoOp commit → phục vụ các lệnh node cửa ngõ đang giữ
```

## 7.5 Retry trùng qua hai GM (P7)

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant N2 as Node 2 (cửa ngõ)
  participant GM5 as GM cũ
  participant GM4 as GM mới
  C->>N2: castVote {requestId p7-12, seq 12}
  N2->>GM5: Forward
  GM5->>GM5: commit offset 42 trên đa số
  GM5-xN2: ForwardReply (GM crash, reply mất)
  N2->>N2: RPC timeout → giữ lệnh, hỏi WhoIsGM
  Note over GM4: bầu cử xong (7.4), NoOp 43 commit
  N2->>GM4: Forward lại cùng requestId p7-12
  GM4->>GM4: processed[p7-12] = offset 42 (dựng từ log)
  GM4-->>N2: ForwardReply {offset 42, kết quả cũ}, không ghi thêm
  N2-->>C: ack ok
  Note over C,GM4: Biến thể clientSeq: client đã đổi ý gửi seq 13 (vote An) → commit,<br/>retry seq 12 đến sau với requestId khác → seq 12 ≤ 13 → Rejected(STALE)
```

## 7.6 Chia mạng 2–3, GM cũ quay lại (P4)

```mermaid
sequenceDiagram
  autonumber
  participant GM5 as Node 5 (GM, term 1)
  participant N4 as Node 4
  participant N3 as Node 3
  participant N12 as Node 1, 2
  Note over GM5,N12: mạng chia {4,5} | {1,2,3}
  GM5->>N4: AppendEntries offset 43 (Vote A)
  N4-->>GM5: AppendAck
  Note over GM5: 2/5 < 3 → không commit.<br/>Hết check-quorum → tự hạ Backup, client phía này thấy "đang chờ"
  Note over N3: hết timeout → Candidate term 2
  N3->>N12: RequestVote {term 2, lastLog (1,42)}
  N12-->>N3: granted → 3/5, N3 là GM term 2
  N3->>N12: commit NoOp 43, rồi Vote B ở 44
  Note over GM5,N12: mạng nối lại
  N3->>N4: AppendEntries {term 2, prev (2,43), [Vote B 44]}
  N4-->>N3: từ chối: offset 43 của N4 mang term 1 (conflictOffset 43)
  N3->>N4: AppendEntries {prev (1,42), [NoOp 43, Vote B 44]}
  N4->>N4: cắt entry (1,43) Vote A, ghi entry term 2
  Note over GM5: tương tự: thấy term 2 → Backup, cắt (1,43), đồng bộ
```

Client của Vote A chưa từng nhận ACK nên sẽ retry; không có action đã ACK nào bị mất (NFR-CON-01).

## 7.7 Hai candidate cùng term (phản ví dụ v1)

```mermaid
sequenceDiagram
  autonumber
  participant N3 as Node 3
  participant N4 as Node 4
  participant N1 as Node 1
  participant N2 as Node 2
  Note over N3,N4: GM5 chết, N3 và N4 hết timeout gần như cùng lúc
  N3->>N3: term 2, votedFor 3
  N4->>N4: term 2, votedFor 4
  N3->>N1: RequestVote{term 2}
  N4->>N2: RequestVote{term 2}
  N1-->>N3: granted (votedFor = 3)
  N2-->>N4: granted (votedFor = 4)
  N3->>N4: RequestVote{term 2}
  N4-->>N3: từ chối (đã bầu 4 trong term 2)
  N4->>N1: RequestVote{term 2}
  N1-->>N4: từ chối (đã bầu 3 trong term 2)
  Note over N3,N2: N3 có 2 phiếu, N4 có 2 phiếu → không ai đạt 3.<br/>Không thể có 2 GM cùng term: hai đa số luôn giao nhau.
  Note over N3: timeout ngẫu nhiên hết trước → term 3, bầu lại và thắng
```

## 7.8 Client mất node cửa ngõ, Resume

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant N2 as Node 2 (cửa ngõ cũ)
  participant N3 as Node 3
  participant GM as GM
  C->>N2: castVote {requestId p1-20, seq 20}
  N2-xC: node 2 chết, socket đóng
  C->>C: pendingUnacked = {p1-20}, chọn node kế tiếp
  C->>N3: resume {playerId p1, token, lastOffset 61}
  N3->>N3: sha256(token) == players[p1].tokenHash ?
  N3-->>C: sự kiện offset 62..70 (chỉ topic game, player:p1, wolves nếu là Sói)
  C->>N3: castVote {requestId p1-20, seq 20} (gửi lại)
  N3->>GM: Forward
  GM->>GM: nếu p1-20 đã commit → trả offset cũ, ngược lại append
  GM-->>N3: ForwardReply {offset k}
  N3-->>C: ack ok
```

## 7.9 Node khởi động lại: snapshot + replay + bù log

```mermaid
sequenceDiagram
  autonumber
  participant N1 as Node 1 (vừa khởi động lại)
  participant D as Đĩa node 1
  participant GM as GM (term 3)
  N1->>D: đọc meta.json {term 2, votedFor 4, commitOffset 60}
  N1->>D: đọc snapshot.json {lastIncludedOffset 55, stateHash}
  N1->>N1: kiểm hash snapshot, state = snapshot.state
  N1->>D: đọc log.jsonl, replay 56..60 → lastApplied 60
  N1->>N1: role = Backup, bắt đầu election timer
  GM->>N1: AppendEntries {term 3, prev (3,75), [76]}
  N1-->>GM: từ chối, conflictOffset 61 (log chỉ tới 60)
  GM->>N1: AppendEntries {prev (2,60), [61..76], commit 75}
  N1->>D: ghi 61..76, fsync
  N1-->>GM: AppendAck {76}
  N1->>N1: apply 61..75, stateHash tại 75 giống mọi node
```

## 7.10 Ghi kết quả ván bằng 2PC (Could)

```mermaid
sequenceDiagram
  autonumber
  participant GM as GM (coordinator)
  participant L as Log nhân bản
  participant ST as Stats service (participant)
  GM->>L: commit GameEnded{winner} + StatsTxPrepare{tx1}
  GM->>ST: PREPARE {tx1, gameResult}
  ST->>ST: ghi tạm vào pending, fsync
  ST-->>GM: VOTE-COMMIT
  GM->>L: commit StatsTxDecision{tx1, COMMIT}
  Note over GM: crash ở đây
  Note over L: GM mới đọc log: tx1 có Decision COMMIT nhưng chưa có StatsTxDone
  L->>ST: (GM mới) COMMIT {tx1}
  ST->>ST: chuyển pending → committed (idempotent theo txId)
  ST-->>L: ACK
  L->>L: commit StatsTxDone{tx1}
```

Khác 2PC kinh điển: quyết định của coordinator nằm trong log đã nhân bản, nên coordinator chết không làm
participant treo (Paxos Commit, Ch7). Nếu Stats trả VOTE-ABORT hoặc timeout trước khi có Decision → ABORT.

## 7.11 Activity: GM xử lý một lệnh ghi

```mermaid
flowchart TD
  A(["Forward(cmd) tới node"]) --> B{Node là GM<br/>và NoOp đã commit?}
  B -- không --> B1[Trả NOT_LEADER + leaderId] --> B2(["Node cửa ngõ thử lại / hỏi WhoIsGM"])
  B -- có --> C{requestId đã có<br/>trong processed?}
  C -- có --> C1([Trả offset + kết quả cũ])
  C -- không --> D{requestId đang chờ commit?}
  D -- có --> D1([Gắn vào promise đang chờ])
  D -- không --> E[Append entry term hiện tại, fsync]
  E --> F[AppendEntries tới 4 backup song song]
  F --> G{matchOffset ≥ k<br/>trên ≥ 3 node?}
  G -- chưa --> H{Còn là GM?}
  H -- có --> F
  H -- không --> H1([Trả NOT_LEADER, client retry])
  G -- rồi --> I[commitOffset = k, apply đến k]
  I --> J{apply trả<br/>Rejected?}
  J -- có --> J1([ForwardReply ok=false, reason, offset k])
  J -- không --> J2([ForwardReply ok=true, offset k])
```

> Kiểm tra luật game (đúng vai, còn sống, đúng pha, clientSeq) nằm **trong `apply`**, không chỉ ở GM
> trước khi append. Lý do: GM có thể kiểm trên trạng thái chưa có entry đang chờ; chỉ `apply` chạy trên
> đúng thứ tự offset ở mọi node. Kiểm trước ở GM chỉ để trả lỗi sớm (ADR-02).
