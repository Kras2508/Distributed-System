# 06. State machine

## 6.1 Vai trò của node (M3)

![Vai trò của node](diagrams/png/06a-vai-tro-node.png)

<sub>Nguồn PlantUML: [diagrams/06a-vai-tro-node.puml](diagrams/06a-vai-tro-node.puml)</sub>

| Trạng thái | Việc làm | Bất biến |
|---|---|---|
| Backup | Nhận AppendEntries, trả lời RequestVote, forward lệnh ghi tới GM | Không tự append entry |
| Candidate | `term++`, `votedFor = self`, fsync, gửi RequestVote | Mỗi term chỉ bỏ 1 phiếu |
| GM / ChờNoOp | Append `NoOp{term}`, replicate; giữ lệnh client | Không trả ACK client nào |
| GM / PhụcVụ | Nhận Forward, append, replicate, commit, chạy PhaseController | Chỉ commit entry của term mình theo đếm đa số |

## 6.2 Pha của ván chơi (M7)

![Pha của ván chơi](diagrams/png/06b-pha-van-choi.png)

<sub>Nguồn PlantUML: [diagrams/06b-pha-van-choi.puml](diagrams/06b-pha-van-choi.puml)</sub>

Mọi mũi tên đều là **một entry đã commit**. Không có chuyển trạng thái nào xảy ra chỉ vì timer cục bộ:
timer của GM chỉ làm GM *propose* `PhaseClosed{timeout}`, còn trạng thái đổi khi entry đó commit.

## 6.3 Kết nối của client (M8)

![Kết nối của client](diagrams/png/06c-ket-noi-client.png)

<sub>Nguồn PlantUML: [diagrams/06c-ket-noi-client.puml](diagrams/06c-ket-noi-client.puml)</sub>

## 6.4 Luật trong `apply` và mã lỗi

Thứ tự kiểm cho mỗi entry có `requestId`: (1) `requestId` đã có trong `processed` → trả kết quả cũ, state
không đổi; (2) `clientSeq ≤` seq đã commit của client đó → `Rejected(STALE)`; (3) luật của loại entry.
Lỗi luật vẫn được ghi vào `processed` để retry nhận cùng kết quả (ADR-02).

| Entry | Điều kiện | Mã lỗi |
|---|---|---|
| `PlayerJoined` | Còn ở `LOBBY` và chưa có seed | `GAME_STARTED` |
| | `playerId` chưa có trong phòng | `BAD_TARGET` |
| | Tối đa 10 người | `ROOM_FULL` |
| `GameStarted` | Còn ở `LOBBY` và chưa có seed | `GAME_STARTED` |
| | `requestedBy` là host | `NOT_HOST` |
| | Ít nhất 5 người | `NOT_ENOUGH_PLAYERS` |
| `NightAction`, `CastVote` | Đúng pha (`NIGHT` / `DAY`) | `WRONG_PHASE` |
| | Pha chưa đóng | `PHASE_CLOSED` |
| | Người gửi còn sống | `NOT_ALIVE` |
| | Đúng vai với hành động (`kill` = Sói, `protect` = Bảo vệ, `inspect` = Tiên tri) | `WRONG_ROLE` |
| | Mục tiêu còn sống | `BAD_TARGET` |
| | Sói không cắn Sói; Tiên tri không soi chính mình | `BAD_TARGET` |
| | Bảo vệ không bảo vệ cùng một người hai đêm liền | `SAME_PROTECT_TWICE` |

Entry hệ thống (do PhaseController propose) không bị reject mà **bỏ qua** (`ignored`, không đổi state)
khi không khớp, nên entry trùng sau failover là vô hại:

- `GameStarted` chia vai nhưng pha **vẫn là `LOBBY`**; pha chỉ đổi khi `PhaseStarted{NIGHT, 1}` commit.
  Một entry làm đúng một việc; PhaseController là bên mở pha.
- `PhaseStarted` chỉ nhận đêm 1 (sau `GameStarted`), ngày cùng round (sau `NightResolved`) hoặc đêm kế
  (sau `VoteTallied`). Sai thứ tự → bỏ qua.
- `PhaseClosed` sai pha/round hoặc pha đã đóng → bỏ qua. `NightResolved`/`VoteTallied` thứ hai cùng
  round → bỏ qua (ADR-03). `GameEnded` khi đã `ENDED` → bỏ qua.

Kiểm phiếu (`VoteTallier`) dùng **đa số tương đối** (plurality): người có nhiều phiếu nhất (hơn hẳn mọi
người khác) bị treo; hoà ở đỉnh hoặc không ai bỏ phiếu → không ai bị treo (ADR-14).
