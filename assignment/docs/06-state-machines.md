# 06. State machine

## 6.1 Vai trò của node (M3)

```mermaid
stateDiagram-v2
  [*] --> Backup : khởi động (nạp meta + snapshot + replay)
  Backup --> Candidate : hết election timeout\n(không nghe heartbeat 1,5–3 s)
  Candidate --> Candidate : hết timeout, không ai thắng\n→ term + 1, bầu lại
  Candidate --> GM : nhận ≥ 3/5 phiếu trong cùng term
  Candidate --> Backup : thấy message có term ≥ của mình\ntừ GM hợp lệ, hoặc term lớn hơn
  GM --> Backup : thấy term lớn hơn
  GM --> Backup : check-quorum thất bại\n(không nghe đa số trong 1 election timeout)

  state GM {
    state "Chờ NoOp" as WaitNoOp
    state "Phục vụ" as Serving
    [*] --> WaitNoOp
    WaitNoOp --> Serving : NoOp của term mình commit
    Serving --> Serving : propose / replicate / commit
  }
```

| Trạng thái | Việc làm | Bất biến |
|---|---|---|
| Backup | Nhận AppendEntries, trả lời RequestVote, forward lệnh ghi tới GM | Không tự append entry |
| Candidate | `term++`, `votedFor = self`, fsync, gửi RequestVote | Mỗi term chỉ bỏ 1 phiếu |
| GM / ChờNoOp | Append `NoOp{term}`, replicate; giữ lệnh client | Không trả ACK client nào |
| GM / PhụcVụ | Nhận Forward, append, replicate, commit, chạy PhaseController | Chỉ commit entry của term mình theo đếm đa số |

## 6.2 Pha của ván chơi (M7)

```mermaid
stateDiagram-v2
  [*] --> Lobby
  Lobby --> Lobby : PlayerJoined
  Lobby --> Night : GameStarted{seed}\n+ PhaseStarted{Night, 1}

  state Night {
    [*] --> NightOpen
    NightOpen --> NightOpen : NightAction (ghi đè cùng actor)
    NightOpen --> NightClosed : PhaseClosed{all | timeout}
    NightClosed --> [*] : NightResolved{deaths, seerResult}
  }

  state Day {
    [*] --> DayOpen
    DayOpen --> DayOpen : CastVote (ghi đè cùng voter)
    DayOpen --> DayClosed : PhaseClosed{all | timeout}
    DayClosed --> [*] : VoteTallied{hanged}
  }

  Night --> Ended : WinChecker có người thắng
  Night --> Day : PhaseStarted{Day, r}
  Day --> Ended : WinChecker có người thắng
  Day --> Night : PhaseStarted{Night, r + 1}
  Ended --> [*] : GameEnded{winner}
```

Mọi mũi tên đều là **một entry đã commit**. Không có chuyển trạng thái nào xảy ra chỉ vì timer cục bộ:
timer của GM chỉ làm GM *propose* `PhaseClosed{timeout}`, còn trạng thái đổi khi entry đó commit.

## 6.3 Kết nối của client (M8)

```mermaid
stateDiagram-v2
  [*] --> Connecting
  Connecting --> Connected : socket mở (node i)
  Connecting --> Connecting : thất bại → node (i+1) mod 5
  Connected --> Joined : join OK (lưu playerId, token)
  Joined --> Joined : lệnh → chờ ACK; sự kiện → lastOffset = offset
  Joined --> Waiting : node báo "đang chờ GM"
  Waiting --> Joined : GM mới sẵn sàng, ACK đến
  Joined --> Reconnecting : socket đóng / ping timeout
  Waiting --> Reconnecting : socket đóng
  Reconnecting --> Resumed : resume{playerId, token, lastOffset} OK ở node khác
  Resumed --> Joined : gửi lại request chưa ACK (requestId cũ)
  Reconnecting --> Reconnecting : node tiếp theo
```
