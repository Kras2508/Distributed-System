# 03. Kiến trúc

Kiến trúc kết hợp ba kiểu của Ch1:
- **client–server có nhân bản**: client nói với một node; 5 node giữ cùng một log;
- **layered** bên trong mỗi node (5 tầng, Clean Architecture: tầng trên không biết chi tiết tầng dưới);
- **event-based (pub/sub)** từ node tới client: sự kiện đã commit được đẩy theo topic.

## 3.1 C4 mức 1: Context

![C4 mức 1: Context](diagrams/png/03a-context.png)

<sub>Nguồn PlantUML: [diagrams/03a-context.puml](diagrams/03a-context.puml)</sub>

## 3.2 C4 mức 2: Container

![C4 mức 2: Container](diagrams/png/03b-container.png)

<sub>Nguồn PlantUML: [diagrams/03b-container.puml](diagrams/03b-container.puml)</sub>

- Năm node chạy **cùng một image, cùng code**; chỉ khác `NODE_ID`. Ai là GM do M3 quyết định lúc chạy.
- Client nối cố định vào node cửa ngõ. Node cửa ngõ forward lệnh ghi tới GM và publish sự kiện đã commit.
- Mỗi node có thư mục dữ liệu riêng (volume): `log.jsonl`, `meta.json`, `snapshot.json`.

## 3.3 C4 mức 3: Component trong một node

![C4 mức 3: Component trong một node](diagrams/png/03c-component.png)

<sub>Nguồn PlantUML: [diagrams/03c-component.puml](diagrams/03c-component.puml)</sub>

Hình chỉ vẽ các phụ thuộc chính giữa tầng để không rối. Đầy đủ:

| Thành phần | Gọi tới |
|---|---|
| GameGateway (M8) | TokenService, CommandForwarder; nhận sự kiện từ EventPublisher |
| CommandForwarder (M8) | `ActionLogPort.propose` nếu node là GM sẵn sàng, ngược lại Forward RPC tới GM |
| PhaseController (M6, chỉ chạy trên GM) | `ActionLogPort.propose`; nghe `onCommitted`, `onRoleChanged` |
| GameStateMachine.apply (M7) | Không gọi gì (thuần, tất định); kết quả đẩy sang EventPublisher và PhaseController |
| ReplicationService (M4, sau ActionLogPort) | LogStore, SnapshotStore, ConsensusModule, RPC; gọi `onCommitted(entry)` |
| ConsensusModule (M3) | ElectionTimer (M2), MetaStore, RPC |
| RPC (M1) | LamportClock, TcpTransport / InMemoryTransport → FaultInjector |
| AdminController (M9) | FaultInjector, ConsensusModule (`/status`), CommittedLog (`/log`) |

**Quy tắc phụ thuộc:** `game/` không import gì từ `transport/`, `cluster/`, `replication/` ngoài
`ActionLogPort` và kiểu `LogEntry`. Nhờ vậy Kras viết và test luật game bằng một `FakeActionLog`
trong bộ nhớ khi lõi cụm chưa xong.

### Hai luồng dữ liệu

![Hai luồng dữ liệu](diagrams/png/03d-hai-luong.png)

<sub>Nguồn PlantUML: [diagrams/03d-hai-luong.puml](diagrams/03d-hai-luong.puml)</sub>

## 3.4 Triển khai

![Triển khai](diagrams/png/03e-trien-khai.png)

<sub>Nguồn PlantUML: [diagrams/03e-trien-khai.puml](diagrams/03e-trien-khai.puml)</sub>

| Thành phần | Cổng | Giao thức |
|---|---|---|
| Client ↔ node | `300x` | Socket.IO (WebSocket) |
| Node ↔ node | `400x` | TCP, frame `[uint32 BE length][JSON envelope]` |
| Admin ↔ node | `500x` | HTTP JSON (NestJS controller), **không** đi qua FaultInjector |
| GM ↔ Stats | `4100` | TCP RPC giống node ↔ node (Could) |

Tiêm lỗi làm ở tầng Transport của từng node (drop/delay/partition theo `senderId`) thay vì `iptables`,
để chạy được cả trong unit test (InMemoryTransport) lẫn Docker. `kill` = `process.exit(1)` hoặc `docker kill`.

`createApp(nodeId, opts)` (`src/bootstrap/app.ts`) mở cổng client và admin mặc định (`listen` mặc định
**true**, vì `main.ts` gọi `createApp(nodeId)` không truyền gì). Test và harness phải truyền `{listen:false}`
(ADR-17).

## 3.5 Tham số thời gian

| Tham số | Giá trị | Ghi chú |
|---|---|---|
| Heartbeat (AppendEntries rỗng) | 300 ms | GM gửi |
| Election timeout | ngẫu nhiên 1 500–3 000 ms, chọn lại mỗi lần | Backup |
| Check-quorum | 1 election timeout | GM tự hạ cấp nếu không nghe đa số |
| RPC timeout | 1 500 ms | RequestVote, AppendEntries. Phải lớn hơn round trip lúc trễ tối đa (NFR-AV-02: 500 ms mỗi chiều = 1 000 ms); với 500 ms reply luôn timeout, check-quorum làm GM tự hạ cấp (152 lần bầu trong 5 phút, ~30 lần/phút) |
| Forward retry | 200 ms × tối đa 25 lần (≈ 5 s) | Node cửa ngõ khi chưa có GM |
| Deadline pha | Đêm 30 s, ngày 60 s | Cấu hình được; demo có thể đặt 10/20 s |
