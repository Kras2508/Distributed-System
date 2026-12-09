# WolfNet — Ma Sói phân tán tự phục hồi

Đồ án môn Hệ phân tán. WolfNet là game Ma Sói nhiều người chơi chạy trên **cụm 5 node giống hệt nhau**.
Game Master (GM) là leader của một **replicated state machine kiểu Raft** tự cài: một log duy nhất,
bầu GM theo term, commit theo quorum. GM chết giữa ván thì cụm tự bầu GM mới, ván chơi **không mất,
không trùng, không mâu thuẫn**.

| | |
|---|---|
| Nhóm | 2 người: **Qbao** (lõi cụm: M1–M4) · **Kras** (game, client, demo: M5–M9) |
| Công nghệ | TypeScript · Node.js 22 LTS · NestJS · Socket.IO · pino · Jest · lõi DS tự viết trên `net` (TCP) |
| Mô hình lỗi | crash-recovery, bán đồng bộ, không Byzantine, N = 2f + 1 = 5 (chịu 2 node chết) |
| Hạn | 12/12/2026 |

## Bản đồ tài liệu

| File | Nội dung | Diagram |
|---|---|---|
| [docs/01-overview.md](docs/01-overview.md) | Mục tiêu, phạm vi, giả định A1–A7, 9 vấn đề P1–P9 | — |
| [docs/02-use-cases.md](docs/02-use-cases.md) | Actor, use case, đặc tả UC | Use case (PlantUML) |
| [docs/03-architecture.md](docs/03-architecture.md) | Kiến trúc C4, tầng trong node, triển khai | Context, Container, Component, Deployment |
| [docs/04-class-diagram.md](docs/04-class-diagram.md) | Lớp và interface theo module | Class diagram (5 hình) |
| [docs/05-data-model.md](docs/05-data-model.md) | Dữ liệu, file trên đĩa, schema entry | ERD |
| [docs/06-state-machines.md](docs/06-state-machines.md) | Trạng thái node, pha game, kết nối client | State diagram (3 hình) |
| [docs/07-sequence-diagrams.md](docs/07-sequence-diagrams.md) | 10 kịch bản chính và lỗi | Sequence (10 hình), Activity |
| [docs/08-protocol.md](docs/08-protocol.md) | Envelope RPC, message giữa node, API WebSocket | — |
| [docs/09-requirements.md](docs/09-requirements.md) | FR M1–M9, NFR, ma trận truy vết | — |
| [docs/10-test-plan.md](docs/10-test-plan.md) | Unit, integration, chaos test, cách đo NFR | — |
| [docs/11-demo-script.md](docs/11-demo-script.md) | Kịch bản demo bảo vệ | — |
| [docs/12-design-decisions.md](docs/12-design-decisions.md) | Quyết định thiết kế bổ sung cho v2 (ADR) | — |
| [report/main.pdf](report/main.pdf) | **Báo cáo thiết kế (tiếng Anh, LaTeX)** — nguồn ở [report/](report/README.md) | 28 hình |
| [tasks/README.md](tasks/README.md) | Phân công, timeline, điểm ghép nối | Gantt |
| [tasks/qbao.md](tasks/qbao.md) | Task chi tiết của Qbao | — |
| [tasks/kras.md](tasks/kras.md) | Task chi tiết của Kras | — |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Quy trình git, branch, PR, code style | — |
| [REVIEW.md](REVIEW.md) | Checklist review PR (Claude dùng tự động) | — |
| [tasks/claude-review.md](tasks/claude-review.md) | Cài và dùng Claude tự review PR | — |
| [frontend/README.md](frontend/README.md) | Giao diện web để demo (người chơi + cụm + tiêm lỗi + log) | — |

Mọi diagram trong `docs/` viết bằng PlantUML (UML chuẩn, trắng đen, nét vẽ tay) ở `docs/diagrams/*.puml`;
ảnh PNG nằm ở `docs/diagrams/png/` và được nhúng vào markdown. Sửa `.puml` xong thì chạy
`scripts/render-uml.sh [file.puml…]` (dùng `plantuml` cài sẵn, nếu không có thì chạy qua podman/docker).
Hình tiếng Anh của báo cáo nằm ở `report/diagrams/*.puml` (danh sách: `report/diagrams.md`); build lại hình + PDF: `npm run diagrams`.

## Giao diện demo

```bash
npm run demo:sim                       # cụm 5 node mô phỏng (khi lõi Raft chưa xong); hoặc docker compose up
cd frontend && npm install && npm run dev   # mở http://localhost:5173
```

Chi tiết và kịch bản demo: [frontend/README.md](frontend/README.md).

Bot và đo số liệu (mỗi lần chạy cần khởi động lại cụm vì một cụm chỉ chơi một ván):

```bash
npm run bots -- 6 --start --retry 0.3 --seed 42   # 6 bot tự chơi trọn ván (bỏ --start nếu người thật làm chủ phòng)
npm run measure -- perf | dup | ct09               # CH-04, CH-05, CT-09 + so stateHash sau mỗi pha → report/measurements.csv
npm run stats [-- --reject]                        # Stats service (2PC, cổng 4100): ghi kết quả ván vào data/stats-data.json
```

## Cấu trúc mã nguồn

```
src/
  shared/       # Envelope, kiểu ID, lỗi chung            (cả hai, chốt ngày 1)
  transport/    # M1  TCP, framing, stub/skeleton, InMemoryTransport + tiêm lỗi   Qbao
  cluster/      # M2  cấu hình cụm, failure detector; M3 bầu GM theo term         Qbao
  replication/  # M4  log, AppendEntries, commit, snapshot; ActionLogPort         Qbao
  clock/        # M5  Lamport, vector clock, gộp log                              Kras
  game/         # M6/M7  luật game thuần apply(state, entry), barrier đêm         Kras
  gateway/      # M8  Socket.IO, forward lệnh ghi, publish, token, resume         Kras
  admin/        # M9  HTTP admin: trạng thái, tiêm lỗi                            Kras
  stats/        # (Could) Stats service + 2PC                                     Kras
config/cluster.json   # 5 node: id, host, wsPort 300x, rpcPort 400x, adminPort 500x
```

Hai người gặp nhau ở **một interface duy nhất**: [src/shared/ports/action-log.port.ts](src/shared/ports/action-log.port.ts).

## Chạy (khi đã có code)

```bash
npm install
npm test                          # unit + cụm InMemory + test kiến trúc
npm run test:ci                   # như CI: thêm cổng coverage
docker compose up --build         # 5 node
npm run client -- --node 2        # client CLI nối vào node 2
npm run admin -- status           # vai trò/term/commitOffset từng node
```
