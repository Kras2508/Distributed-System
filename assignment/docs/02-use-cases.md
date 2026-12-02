# 02. Use case

## 2.1 Actor

| Actor | Loại | Mô tả |
|---|---|---|
| Người chơi | Chính | Người dùng Client CLI. Kế thừa thành Dân, Sói, Bảo vệ, Tiên tri sau khi chia vai |
| Sói / Bảo vệ / Tiên tri | Chính (con của Người chơi) | Có thêm hành động đêm riêng |
| Chủ phòng | Chính (con của Người chơi) | Người tham gia đầu tiên; được bắt đầu ván |
| Người vận hành (Operator) | Chính | Người demo: xem trạng thái cụm, tiêm lỗi, khởi động lại node |
| Đồng hồ pha (Timer) | Phụ (hệ thống) | Đếm `deadline` trên GM, kích hoạt đóng pha khi hết giờ |
| Stats service | Phụ (hệ thống ngoài, Could) | Lưu kết quả ván; participant của 2PC |

GM **không** phải actor: GM là một vai trò bên trong hệ thống (node đang là leader).

## 2.2 Diagram (Mermaid)

Tách hai hình cho dễ đọc: (a) người chơi, (b) vận hành và hệ thống.

### (a) Use case của người chơi

```mermaid
flowchart LR
  P(["👤 Người chơi"])
  H(["👤 Chủ phòng"])
  W(["👤 Sói"])
  G(["👤 Bảo vệ"])
  S(["👤 Tiên tri"])

  subgraph WolfNet["Hệ thống WolfNet"]
    direction TB
    UC01(["UC01 Tham gia phòng"])
    UC02(["UC02 Bắt đầu ván"])
    UC03(["UC03 Nhận vai bí mật"])
    UC05(["UC05 Xem kết quả đêm"])
    UC06(["UC06 Bỏ phiếu treo cổ"])
    UC07(["UC07 Xem kết quả ngày / kết thúc"])
    UC08(["UC08 Kết nối lại (Resume)"])
    UC04a(["UC04a Cắn"])
    UC04b(["UC04b Bảo vệ"])
    UC04c(["UC04c Soi"])
    UC04(["UC04 Hành động đêm"])
    UC09(["UC09 Xác thực token"])
  end

  P --- UC01 & UC03 & UC05 & UC06 & UC07 & UC08
  H --- UC02
  W --- UC04a
  G --- UC04b
  S --- UC04c
  H -. kế thừa .-> P
  W -. kế thừa .-> P
  G -. kế thừa .-> P
  S -. kế thừa .-> P
  UC04a -. extend .-> UC04
  UC04b -. extend .-> UC04
  UC04c -. extend .-> UC04
  UC03 & UC04 & UC06 & UC08 -. include .-> UC09
```

### (b) Use case vận hành và hệ thống

```mermaid
flowchart LR
  O(["👤 Người vận hành"])
  T(["⏱ Đồng hồ pha"])
  subgraph WolfNet["Hệ thống WolfNet"]
    direction TB
    UC11(["UC11 Xem trạng thái cụm"])
    UC12(["UC12 Tiêm lỗi"])
    UC13(["UC13 Khởi động lại node"])
    UC14(["UC14 Gộp log theo Lamport"])
    UC10(["UC10 Đóng pha (barrier)"])
    UC04(["UC04 Hành động đêm"])
    UC06(["UC06 Bỏ phiếu treo cổ"])
    UC07(["UC07 Kết thúc ván"])
    UC15(["UC15 Ghi kết quả ván (2PC, Could)"])
  end
  ST(["🗄 Stats service"])
  O --- UC11 & UC12 & UC13 & UC14
  T --- UC10
  UC04 -. kết thúc bằng .-> UC10
  UC06 -. kết thúc bằng .-> UC10
  UC07 -. include .-> UC15
  UC15 --- ST
```

## 2.3 Diagram (PlantUML, dùng cho báo cáo nếu cần ký hiệu UC chuẩn)

```plantuml
@startuml
left to right direction
skinparam packageStyle rectangle
actor "Người chơi" as P
actor "Chủ phòng" as H
actor "Sói" as W
actor "Bảo vệ" as G
actor "Tiên tri" as S
actor "Người vận hành" as O
actor "Đồng hồ pha" as T <<system>>
actor "Stats service" as ST <<system>>
H --|> P
W --|> P
G --|> P
S --|> P
rectangle "WolfNet (cụm 5 node)" {
  usecase "UC01 Tham gia phòng" as UC01
  usecase "UC02 Bắt đầu ván" as UC02
  usecase "UC03 Nhận vai bí mật" as UC03
  usecase "UC04 Hành động đêm" as UC04
  usecase "UC04a Cắn" as UC04a
  usecase "UC04b Bảo vệ" as UC04b
  usecase "UC04c Soi" as UC04c
  usecase "UC05 Xem kết quả đêm" as UC05
  usecase "UC06 Bỏ phiếu treo cổ" as UC06
  usecase "UC07 Xem kết quả / kết thúc" as UC07
  usecase "UC08 Kết nối lại" as UC08
  usecase "UC09 Xác thực token" as UC09
  usecase "UC10 Đóng pha (barrier)" as UC10
  usecase "UC11 Xem trạng thái cụm" as UC11
  usecase "UC12 Tiêm lỗi" as UC12
  usecase "UC13 Khởi động lại node" as UC13
  usecase "UC14 Gộp log Lamport" as UC14
  usecase "UC15 Ghi kết quả ván (2PC)" as UC15
}
P --> UC01
P --> UC03
P --> UC05
P --> UC06
P --> UC07
P --> UC08
H --> UC02
W --> UC04a
G --> UC04b
S --> UC04c
UC04a .> UC04 : <<extend>>
UC04b .> UC04 : <<extend>>
UC04c .> UC04 : <<extend>>
UC03 .> UC09 : <<include>>
UC04 .> UC09 : <<include>>
UC06 .> UC09 : <<include>>
UC08 .> UC09 : <<include>>
T --> UC10
O --> UC11
O --> UC12
O --> UC13
O --> UC14
UC07 .> UC15 : <<include>>
UC15 --> ST
@enduml
```

## 2.4 Đặc tả use case chính

### UC01 Tham gia phòng
| Mục | Nội dung |
|---|---|
| Actor | Người chơi |
| Tiền điều kiện | Client nối được tới một node bất kỳ (node cửa ngõ); game ở pha `Lobby` |
| Luồng chính | 1. Client gửi `join{name, requestId, clientSeq}`. 2. Node cửa ngõ sinh `playerId` và `token` 128 bit, forward `PlayerJoined{playerId, name, tokenHash}` tới GM. 3. GM append, commit qua quorum. 4. Node cửa ngõ chờ `lastApplied ≥ offset`, trả `{playerId, token, offset}`. 5. Mọi node publish `PlayerJoined` trên topic `game` |
| Luồng phụ | 3a. Phòng đầy / đã bắt đầu → `apply` trả `Rejected(ROOM_FULL / GAME_STARTED)`. 3b. GM đang bầu cử → node cửa ngõ giữ lệnh, thử lại (FR-M1-08) |
| Hậu điều kiện | Có entry `PlayerJoined` đã commit; token chỉ client giữ, log chỉ giữ hash |
| FR | FR-M7-01, FR-M8-01, FR-M1-08 |

### UC02 Bắt đầu ván
| Mục | Nội dung |
|---|---|
| Actor | Chủ phòng |
| Tiền điều kiện | ≥ 5 người chơi, pha `Lobby` |
| Luồng chính | 1. Chủ phòng gửi `start`. 2. GM sinh `seed`, append `GameStarted{seed}`, commit. 3. Mọi node `apply` → chia vai tất định từ seed. 4. GM append `PhaseStarted{Night, round 1, deadline}` |
| Luồng phụ | Không phải chủ phòng / thiếu người → `Rejected` |
| Hậu điều kiện | Mọi node có cùng bảng vai; mỗi client nhận vai qua topic `player:<id>`, Sói nhận đồng đội qua `wolves` |
| FR | FR-M7-02, FR-M7-03 |

### UC04 Hành động đêm (UC04a/b/c)
| Mục | Nội dung |
|---|---|
| Actor | Sói, Bảo vệ, Tiên tri (còn sống) |
| Tiền điều kiện | Pha `Night` đang mở; token hợp lệ |
| Luồng chính | 1. Client gửi `nightAction{kind: kill|protect|inspect, target, requestId, clientSeq, token}`. 2. Node cửa ngõ kiểm token, forward tới GM. 3. GM dedup (requestId, clientSeq), append `NightAction`, commit. 4. ACK về client. 5. Nếu đủ hành động của mọi vai còn sống → UC10 |
| Luồng phụ | 1a. Chọn lại → entry sau thay entry trước của cùng người. 3a. requestId đã xử lý → trả kết quả cũ, không ghi thêm. 3b. clientSeq ≤ seq đã commit → `Rejected(STALE)`. 3c. Sai vai / đã chết / pha đã đóng → `Rejected` |
| Hậu điều kiện | Hành động nằm trên đa số node; không ai khác biết nội dung |
| FR | FR-M6-01, FR-M5-02, FR-M4-07 |

### UC06 Bỏ phiếu treo cổ
| Mục | Nội dung |
|---|---|
| Actor | Người chơi còn sống |
| Tiền điều kiện | Pha `Day` đang mở |
| Luồng chính | 1. `castVote{target, requestId, clientSeq, token}`. 2. Forward → GM append `CastVote`, commit. 3. Publish `VoteCast` (công khai ai bỏ cho ai). 4. Đủ phiếu hoặc hết giờ → UC10 → GM append `VoteTallied{hanged | null}` |
| Luồng phụ | GM chết sau commit nhưng trước ACK → client retry cùng requestId qua GM mới → trả offset cũ (kịch bản 7.4) |
| Hậu điều kiện | Kết quả treo cổ giống nhau trên mọi node |
| FR | FR-M7-05..08, FR-M5-02 |

### UC08 Kết nối lại (Resume)
| Mục | Nội dung |
|---|---|
| Actor | Người chơi |
| Tiền điều kiện | Client có `playerId`, `token`, `lastOffset` |
| Luồng chính | 1. Mất kết nối node cửa ngõ → client chọn node kế tiếp trong danh sách. 2. Gửi `resume{playerId, token, lastOffset}`. 3. Node kiểm `hash(token)`, gửi bù sự kiện từ `lastOffset + 1` theo quyền của player. 4. Client gửi lại các request chưa ACK với requestId cũ |
| Luồng phụ | Token sai → từ chối, đóng socket (NFR-SEC-01) |
| FR | FR-M8-03, FR-M8-04 |

### UC10 Đóng pha (barrier)
| Mục | Nội dung |
|---|---|
| Actor | Đồng hồ pha (hoặc hệ thống khi đủ hành động) |
| Luồng chính | 1. GM thấy đủ hành động của mọi vai còn sống **hoặc** hết `deadline`. 2. GM append `PhaseClosed{phase, round, reason: all|timeout}`, commit. 3. GM tính kết quả bằng hàm tất định trên các entry trước `PhaseClosed`. 4. Append `NightResolved` / `VoteTallied`, commit. 5. Append `PhaseStarted` pha kế hoặc `GameEnded` |
| Luồng phụ | GM chết giữa 2 và 4 → GM mới, sau khi NoOp commit, thấy `PhaseClosed` thiếu kết quả → tính lại, ra cùng kết quả (FR-M6-04) |
| FR | FR-M6-01..04, FR-M7-06 |

### UC12 Tiêm lỗi
| Mục | Nội dung |
|---|---|
| Actor | Người vận hành |
| Luồng chính | `npm run admin -- <lệnh>` gọi HTTP admin của node: `kill`, `pause <s>`, `drop <pct>`, `delay <ms>`, `partition <A|B>`, `heal` |
| Hậu điều kiện | Transport của node áp dụng quy tắc lỗi; message admin không bị ảnh hưởng |
| FR | FR-M9-01..05 |

### UC15 Ghi kết quả ván (Could)
| Mục | Nội dung |
|---|---|
| Actor | Stats service (participant), GM (coordinator) |
| Luồng chính | 1. GM append `StatsTxPrepare{txId}` rồi gửi PREPARE tới Stats. 2. Stats ghi tạm, trả VOTE-COMMIT / VOTE-ABORT. 3. GM append `StatsTxDecision{txId, COMMIT|ABORT}` vào log, commit. 4. Gửi quyết định tới Stats |
| Luồng phụ | GM chết sau bước 3 → GM mới đọc log, gửi tiếp quyết định (coordinator nhân bản → không blocking) |
| FR | FR-M6-05 |
