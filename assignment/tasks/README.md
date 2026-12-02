# Phân công nhóm

| Thành viên | Vai | Module | File task |
|---|---|---|---|
| **Qbao** | Người A — lõi cụm | M1 Transport/RPC, M2 Cluster, M3 Bầu GM, M4 Replication & Recovery | [qbao.md](qbao.md) |
| **Kras** | Người B — game, client, demo | M5 Đồng hồ, M6 Đêm/barrier, M7 Luật game, M8 Gateway/Client, M9 Admin/Docker, (Could) 2PC | [kras.md](kras.md) |

**Vì sao chia theo tầng:** hai người gặp nhau ở đúng một interface (`ActionLogPort`). Kras viết và test
toàn bộ game trên `FakeActionLog` từ ngày 1 mà không phải chờ Raft; Qbao test Raft bằng entry giả mà
không cần luật game. Ghép thật từ ngày 6/12.

## Cân bằng khối lượng (ước lượng giờ)

| | Qbao | Kras |
|---|---|---|
| Code lõi / game (Must) | QB-01…09: 42 h | KR-01…08: 36 h |
| Công cụ demo + đo | QB-10, QB-11: 6 h | KR-09: 4 h |
| Could | — | KR-10 (2PC Stats): 5 h |
| Báo cáo + slide + diễn tập | QB-12: 6 h | KR-11 (thêm video): 7 h |
| **Tổng** | **≈ 54 h** | **≈ 52 h** (47 h nếu bỏ Could) |
| Bước demo đứng trình bày | 0, 3, 5, 6 | 1, 2, 4, 7 |
| Chương báo cáo viết chính | 3, 5, 7, nửa 6, nửa 10 | 1, 2, 8, 9, nửa 6, nửa 10 |

Phần của Qbao ít task hơn nhưng khó hơn (bầu cử + replication là phần chấm nặng nhất); phần của Kras nhiều
đầu việc hơn nhưng mỗi việc nhỏ. Nếu Qbao trễ ở QB-05/06 thì Kras nhận QB-10 (admin watch + gộp log, vì
Lamport là module của Kras) để cân lại.

## Điểm ghép nối (chốt trong ngày 2/12, không đổi nếu chưa bàn)

| Hợp đồng | File | Ai sở hữu | Ai dùng |
|---|---|---|---|
| `ActionLogPort`, `ProposedEntry`, `LogEntry`, `ProposeResult` | [src/shared/ports/action-log.port.ts](../src/shared/ports/action-log.port.ts) | Qbao | Kras |
| `EntryType`, payload từng entry | [src/shared/types/entries.ts](../src/shared/types/entries.ts) | Kras | Qbao (chỉ lưu, không đọc payload) |
| `Envelope`, `MessageType` | [src/shared/types/envelope.ts](../src/shared/types/envelope.ts) | Qbao | Kras (Lamport, admin) |
| `LogicalClock` (interface) / `LamportClock` | [src/shared/ports/clock.port.ts](../src/shared/ports/clock.port.ts) / [src/clock/lamport.ts](../src/clock/lamport.ts) | Kras | Qbao (RpcClient tick khi gửi/nhận) |
| `NodeStatus` cho `/status` | [src/shared/types/status.ts](../src/shared/types/status.ts) | Qbao | Kras (admin) |
| `FaultInjector` | [src/shared/ports/fault-injector.port.ts](../src/shared/ports/fault-injector.port.ts) | Qbao | Kras (HTTP admin gọi vào) |
| `ForwardPort` (forward, whoIsGM) | [src/shared/ports/forward.port.ts](../src/shared/ports/forward.port.ts) | Qbao | Kras (`CommandForwarder`) |
| `SnapshotPort`, `ProcessedLookup`, `StateHashProvider` | [src/shared/ports/hooks.port.ts](../src/shared/ports/hooks.port.ts) | Qbao | Kras (cài hook, gọi snapshot) |
| `startCore` / `Core` | [src/bootstrap/core.ts](../src/bootstrap/core.ts) | Qbao | `main.ts`, Kras (`attach(core)`) |
| `createApp` / `App` / `GameHooks` | [src/bootstrap/app.ts](../src/bootstrap/app.ts) | Kras | `main.ts`, Qbao (`ClusterHarness`) |

Đổi hợp đồng = mở PR riêng chỉ sửa file hợp đồng, người kia approve. [src/main.ts](../src/main.ts) đã viết xong và
chỉ nối `createApp` → `startCore` → `attach`: **không ai cần sửa main.ts**, mỗi người chỉ sửa file bootstrap của mình.

## Ai sở hữu file nào

Chỉ sửa file của mình. Cần đổi file của người kia → nhắn trước, hoặc để họ sửa. Như vậy hai người không bao giờ conflict.

| Đường dẫn | Qbao | Kras |
|---|---|---|
| `src/shared/**` (mọi hợp đồng) | PR `chore/contracts-...` riêng, người kia approve | PR `chore/contracts-...` riêng, người kia approve |
| `src/transport/**`, `src/cluster/**` | ✅ | |
| `src/replication/**` | ✅ (trừ `fake-action-log.ts`) | `fake-action-log.ts` |
| `src/bootstrap/core.ts` | ✅ | |
| `src/bootstrap/app.ts`, `src/game/**`, `src/gateway/**`, `src/clock/**`, `src/stats/**` | | ✅ |
| `src/admin/admin.controller.ts` | | ✅ |
| `src/admin/log-merger.ts`, `src/admin/status-table.ts` | ✅ | |
| `test/unit/<tầng>/` | theo tầng của mình | theo tầng của mình |
| `test/integration/cluster-harness.ts`, `election/replication/restart.spec.ts` | ✅ | |
| `test/integration/game-*.spec.ts`, `failover-phase.spec.ts`, `retry.spec.ts` | | ✅ |
| `scripts/admin/status.ts`, `scripts/merge-logs.ts` | ✅ | |
| `scripts/admin/index.ts`, `scripts/admin/faults.ts`, `scripts/client-cli.ts`, `scripts/bots.ts`, `Dockerfile`, `docker-compose.yml` | | ✅ |
| `src/main.ts`, `test/architecture/**`, `scripts/check-coverage.mjs`, `package.json` | PR `chore/...` riêng, cả hai đồng ý | |

`package.json`: thêm thư viện → PR `chore/deps` riêng, nhỏ, merge ngay, người kia rebase. Không thêm thư viện trong PR tính năng.

## Làm song song — chỗ nào có thể phải chờ và cách gỡ

| Ai cần | Cái gì | Của task | Không chờ bằng cách |
|---|---|---|---|
| Qbao QB-03 | `LamportClock` | KR-01 | Nhận `LogicalClock` qua constructor, test bằng clock giả. KR-01 giao trước trưa 3/12 |
| Kras KR-05 | `ForwardStub` | QB-03 | Code trên `ForwardPort` (đã có), test bằng bản giả |
| Kras KR-05/07 | `RaftActionLog` | QB-06/07 | Code trên `ActionLogPort` + `FakeActionLog` (KR-04, làm đầu tiên) |
| Qbao QB-07 | `lookupProcessed` | KR-02/05 | Kiểu `ProcessedLookup` đã chốt; test bằng hàm giả |
| Kras KR-07 | `SnapshotStore` | QB-08 | `SnapshotPort` đã chốt; test bằng bản giả ghi vào mảng |
| Kras KR-08 | `FaultInjector` thật | QB-02 | `FaultInjectorPort` đã chốt; test bằng bản giả |
| Qbao QB-10 | HTTP admin | KR-08 | Code theo docs/08 §8.3 và `NodeStatus`; test bằng `fetch` giả |
| Kras CT-08/09/10 | `ClusterHarness` | QB-09 | QB-09a chốt API harness tối 5/12 (PR riêng); Kras viết test ngay, chạy xanh khi QB-07 merge |

Chỉ còn **một** điểm thật sự phải gặp nhau: ngày 6/12 chạy CT-08 trên `RaftActionLog` (mốc M2).

**Subtask:** mỗi task trong `qbao.md`/`kras.md` đã chia thành subtask 1–3 giờ (ví dụ `QB-05b`, `KR-02e`), mỗi subtask một PR, một branch (`qb/05b-request-vote`), có test riêng. Tổng khoảng 38 subtask Qbao, 40 subtask Kras. Subtask của cùng một task làm tuần tự (cùng file, cùng người nên không conflict); tick ☐ khi PR merge.

**Tránh conflict khi làm:** mỗi sáng `git fetch && git rebase origin/dev` trên branch của mình; PR nhỏ (≤ 1 task,
lý tưởng < 300 dòng); merge vào `dev` trong ngày, không để branch sống quá 2 ngày.

## Mốc

| Mốc | Ngày | Điều kiện đạt | Ai |
|---|---|---|---|
| M0 Kickoff | 2/12 | Repo, docs, hợp đồng chốt (kể cả toàn bộ `src/shared/`, bootstrap); `npm run test:ci` xanh | Cả hai |
| M1 Lõi chạy riêng | 5/12 tối | Qbao: 5 node InMemory bầu được GM, commit entry giả, CT-01/02 xanh. Kras: ván đầy đủ trên FakeActionLog + CLI 1 node | Mỗi người |
| M2 Ghép + failover | 8/12 tối | Ván đầy đủ trên RaftActionLog, kill GM mỗi pha vẫn đúng (CT-08, CT-09, CT-10) | Cả hai |
| M3 Demo + số liệu | 10/12 tối | Docker 5 node, admin tiêm lỗi, đo AV-01/AV-02/CON-04/PERF-01 có CSV | Cả hai |
| M4 Nộp | 12/12 | Báo cáo + slide + video dự phòng + tag `v1.0` | Cả hai |

```mermaid
gantt
  title WolfNet — kế hoạch 2/12 → 12/12/2026
  dateFormat YYYY-MM-DD
  axisFormat %d/%m
  todayMarker off
  section Chung
  Kickoff, chốt hợp đồng           :milestone, m0, 2026-12-02, 0d
  Ghép ActionLogPort                :crit, int1, 2026-12-06, 1d
  Diễn tập demo x3                  :crit, demo, 2026-12-11, 1d
  Báo cáo + slide                   :rep, 2026-12-10, 3d
  Nộp                               :milestone, m4, 2026-12-12, 0d
  section Qbao (lõi cụm)
  QB-01..03 Transport, RPC          :qb1, 2026-12-03, 2d
  QB-04 Meta/LogStore + fsync       :qb4, 2026-12-04, 1d
  QB-05 Bầu GM theo term            :qb5, 2026-12-05, 1d
  QB-06 AppendEntries, commit, NoOp :qb6, 2026-12-05, 1d
  QB-07 RaftActionLog + Forward     :qb7, 2026-12-06, 1d
  QB-08 Snapshot + restart          :qb8, 2026-12-07, 1d
  QB-09a API ClusterHarness          :qb9a, 2026-12-05, 1d
  QB-09b Test cụm + bất biến        :qb9, 2026-12-07, 2d
  QB-10 Admin watch + gộp log       :qb10, 2026-12-09, 1d
  QB-11 Đo AV-01, AV-02, CON-03     :qb11, 2026-12-10, 1d
  section Kras (game, client, demo)
  KR-01 Lamport + FakeActionLog     :kr1, 2026-12-03, 1d
  KR-02..03 Luật game thuần         :kr2, 2026-12-03, 3d
  KR-04 Gateway + CLI 1 node        :kr4, 2026-12-05, 1d
  KR-05 Forward + publish           :kr5, 2026-12-06, 1d
  KR-06 requestId, seq, token, Resume :kr6, 2026-12-07, 1d
  KR-07 PhaseController + phục hồi  :kr7, 2026-12-08, 1d
  KR-08 Admin HTTP + Docker         :kr8, 2026-12-09, 1d
  KR-09 Bot + đo PERF, CON          :kr9, 2026-12-10, 1d
  KR-10 2PC Stats (Could)           :kr10, 2026-12-10, 1d
```

## Nhịp làm việc

- **Sync 15 phút mỗi tối (21:00):** xong gì / mai làm gì / đang chặn bởi gì. Ghi 3 dòng vào [log.md](log.md).
- **Mọi thay đổi code qua PR vào `dev`.** Claude tự review theo [REVIEW.md](../REVIEW.md), Kras merge — xem [claude-review.md](claude-review.md).
- **PR nhỏ, review chéo trong 12 giờ.** Không ai merge PR của chính mình vào `main` (trừ sửa docs).
- **Definition of Done cho mọi task có code:**
  1. Có đủ test trong mục "Test bắt buộc" của task, tên bắt đầu bằng ID, đúng thư mục.
  2. `npm run typecheck && npm run test:ci` xanh ở máy mình: unit + integration + test kiến trúc AT-* + coverage
     (≥ 80% dòng mỗi file ở transport/cluster/replication/game, ≥ 70% phần khác).
  3. Claude review ✅ (không còn 🔴, kể cả lỗi về test: expected sai spec, thiếu case biên, test không bắt được lỗi).
  4. Cập nhật docs nếu đổi thiết kế; Kras merge vào `dev`.
- **Test kiến trúc (`npm run test:arch`) tự chặn:** import sai tầng, `new` lớp hạ tầng ngoài `src/bootstrap/`, import vòng,
  `Date.now/Math.random/I-O` trong `src/game`, file > 300 dòng, lớp > 10 method public, interface > 8 method,
  file có logic mà không có test, test không có `expect`, `.only/.skip`, test thiếu ID hoặc sai thư mục.
  Bảng đầy đủ ở [CONTRIBUTING.md](../CONTRIBUTING.md#test-kiến-trúc).
- **Hiểu phần của nhau:** mỗi người tự đọc PR của người kia đủ để trả lời câu hỏi bảo vệ về phần đó.
- Bị chặn > 2 giờ → nhắn ngay, không chờ sync tối.

## Báo cáo: ai viết phần nào

Xem [../report/README.md](../report/README.md). Tóm tắt: Qbao viết chương mô hình hệ thống, bầu GM,
replication, phục hồi, kết quả đo failover. Kras viết use case, luật game, đêm/barrier, thứ tự & đồng hồ,
client/pub-sub/bảo mật, kiểm thử, demo. Hai người cùng viết mở đầu, kết luận, slide.

## Phương án cắt khi trễ (theo thứ tự)

1. Bỏ 2PC Stats (KR-10) và vector clock.
2. Bỏ snapshot (QB-08): replay từ offset 0 vẫn đúng, chỉ chậm hơn.
3. Bỏ Docker, chạy 5 tiến trình local (`npm run cluster:local`).
4. Bỏ Resume sang node khác (giữ client nối node cố định, demo chỉ kill GM không kill node cửa ngõ).

**Không được cắt:** bầu theo term + fsync votedFor, log matching + cắt đuôi, commit theo term + NoOp,
dedup requestId trong log, NightResolved một entry. Đây là phần chấm điểm.
