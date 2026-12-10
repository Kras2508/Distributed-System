# Task của Kras — game, client, demo (M5, M6, M7, M8, M9, Could)

Bạn sở hữu mọi thứ người chơi và giám khảo **nhìn thấy**, cộng với phần "kết quả đêm nguyên tử".
Đọc trước: [docs/02-use-cases.md](../docs/02-use-cases.md), [docs/05-data-model.md](../docs/05-data-model.md),
[docs/06-state-machines.md](../docs/06-state-machines.md), [docs/12-design-decisions.md](../docs/12-design-decisions.md),
mục 7–9 thiết kế v2.

Quy tắc vàng: **`src/game/` không import `transport/`, `cluster/`, `replication/`** ngoài
`ActionLogPort` và `LogEntry`. `apply` không gọi `Date.now()`, `Math.random()`.

Branch: `kr/<task-id>-<tên-ngắn>`, ví dụ `kr/03-night-resolver`.

**Mọi task có code đều phải kèm test** (mục "Test bắt buộc"), tên test bắt đầu bằng ID, đặt đúng thư mục
`test/unit/<tầng>/` hoặc `test/integration/`. CI chạy `npm run test:ci`: test kiến trúc AT-* (tầng, `apply` thuần,
kích thước lớp) + coverage ≥ 80% dòng cho `src/game`, ≥ 70% cho `src/{gateway,admin,clock,stats}`.
Bạn không bao giờ phải chờ code của Qbao: mọi thứ cần từ lõi cụm đã có interface (`ActionLogPort`, `ForwardPort`,
`SnapshotPort`, `FaultInjectorPort`) → viết bản giả trong test.

---

## KR-00 · Chốt hợp đồng với Qbao — 2/12 · cả hai
- Duyệt [src/shared/types/entries.ts](../src/shared/types/entries.ts) (bạn sở hữu) và [src/shared/ports/action-log.port.ts](../src/shared/ports/action-log.port.ts).
- **Xong khi:** PR `chore/contracts` được cả hai approve.

## KR-01 · LamportClock (+ VectorClock Could) — 3/12
- **File:** `src/clock/lamport.ts`, `src/clock/vector-clock.ts`
- **FR:** M5-03, M5-05
- **Làm:** `tick()`, `onReceive(remote) = max(local, remote) + 1`, `now()`. Logger pino con gắn `{nodeId, term, lamport}` vào mọi dòng. Giao sớm cho Qbao dùng trong `RpcClient`.
- **Test bắt buộc:** UT-M5-01 `test/unit/clock/lamport.spec.ts`.
- **Giao sớm:** PR riêng trước trưa 3/12 (tự tạo `src/clock/lamport.ts`, cài `LogicalClock` trong `src/shared/ports/clock.port.ts`; QB-03 dùng; trước đó Qbao dùng clock giả nên không ai bị chặn).

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-01a` LamportClock + interface `LogicalClock` — **giao trước trưa 3/12** | 1 | UT-M5-01 |
| ☑ | `KR-01b` Logger pino gắn `{nodeId, term, lamport}` | 1 | UT-M5-01 |

## KR-02 · GameState + apply + hash — 3–4/12 ⭐
- **File:** `src/game/game-state.ts`, `src/game/state-machine.ts`, `src/game/role-assigner.ts`, `src/game/hash.ts`
- **FR:** M7-01…04, M5-01, M5-02
- **Làm:**
  - `apply(state, entry): {state, result, events}` — thuần, không mutate input (dùng structuredClone hoặc immer).
  - Dedup trong apply: `processed[requestId]` có rồi → trả result cũ, không đổi state. `clientSeq ≤ clientSeq[clientId]` → `Rejected(STALE)`. Mọi entry có requestId đều được ghi vào `processed` (kể cả Rejected) — ADR-02.
  - Kiểm luật: đúng pha, pha chưa đóng, actor còn sống, đúng vai, target hợp lệ, Bảo vệ không bảo vệ cùng người 2 đêm liền.
  - `RoleAssigner.assign(sortedPlayerIds, seed)`: PRNG có seed (mulberry32) + Fisher–Yates; 5–7 người: 1 Sói; 8–10: 2 Sói.
  - `hash(state)`: sha256 của canonical JSON (sắp key, Map → mảng sắp).
- **Test bắt buộc:** UT-M5-02, UT-M7-06 `test/unit/game/state-machine.spec.ts`; UT-M7-01 `role-assigner.spec.ts`;
  UT-M7-07 `hash.spec.ts` (property test với fast-check: replay hai lần cùng hash, 1 000 log).

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-02a` GameState (kiểu, state ban đầu, clone) | 1.5 | — |
| ☑ | `KR-02b` `hash.ts`: canonical JSON, sha256 | 1.5 | UT-M7-07 |
| ☑ | `KR-02c` RoleAssigner: mulberry32, Fisher–Yates, số Sói theo người chơi | 1.5 | UT-M7-01 |
| ☑ | `KR-02d` `apply` khung: dispatch theo EntryType, dedup requestId, `clientSeq` STALE | 2.5 | UT-M5-02 |
| ☑ | `KR-02e` `apply` kiểm luật: đúng pha, pha chưa đóng, còn sống, đúng vai, target, Bảo vệ 2 đêm liền | 3 | UT-M7-06 |
| ☑ | `KR-02f` Property test replay hai lần cùng hash (fast-check, 1 000 log) | 1.5 | UT-M7-07 |

## KR-03 · NightResolver, VoteTallier, WinChecker — 4–5/12
- **File:** `src/game/night-resolver.ts`, `src/game/vote-tallier.ts`, `src/game/win-checker.ts`
- **FR:** M6-03, M7-05, M7-07, M7-08
- **Làm:** hàm thuần trên state tại thời điểm `PhaseClosed`. Nhiều Sói chọn khác nhau → lấy NightAction Sói có offset lớn nhất. Hoà phiếu → `null`.
- **Test bắt buộc:** UT-M7-02, UT-M7-03 `test/unit/game/night-resolver.spec.ts`; UT-M7-04 `vote-tallier.spec.ts`;
  UT-M7-05 `win-checker.spec.ts`. Đặc biệt UT-M7-03 (hoán vị thứ tự action → cùng kết quả: chứng minh hành động đêm giao hoán, P6).

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-03a` NightResolver (kill/protect, nhiều Sói, giao hoán) | 2 | UT-M7-02, UT-M7-03 |
| ☑ | `KR-03b` VoteTallier (đa số, hoà → null, phiếu ghi đè) | 1.5 | UT-M7-04 |
| ☑ | `KR-03c` WinChecker | 1 | UT-M7-05 |

## KR-04 · FakeActionLog + Gateway + Client CLI trên 1 node — 5/12
- **File:** `src/replication/fake-action-log.ts` (file của bạn dù nằm trong replication/), `src/gateway/game.gateway.ts`,
  `src/gateway/event-publisher.ts`, `src/bootstrap/app.ts` (`createApp`, composition root của bạn), `scripts/client-cli.ts`
- **FR:** M8-01, M8-06, M8-07
- **Làm:**
  - `FakeActionLog`: propose → gán offset tăng dần → gọi onCommitted đồng bộ. Làm **đầu tiên** (3/12) vì test game, PhaseController
    và CLI 1 node đều dùng. Ngữ nghĩa phải giống bản thật (có chế độ backup ném `NotLeaderError`), nếu không test xanh giả.
  - NestJS `@WebSocketGateway` namespace `/game` theo docs/08 §8.2. Mỗi socket sau join/resume `join` vào room `game`, `player:<id>`, (`wolves` nếu là Sói).
  - `EventPublisher`: nhận `events` từ apply, emit kèm offset, giữ `history` để Resume.
  - Client CLI (readline + socket.io-client): lệnh `join <tên>`, `start`, `kill|protect|inspect <tên>`, `vote <tên>`, `state`; in sự kiện có màu; lưu `playerId/token/lastOffset` vào `~/.wolfnet-<name>.json`.
- **Test bắt buộc:** UT-M8-04 `test/unit/replication/fake-action-log.spec.ts`; UT-M8-01 `test/unit/gateway/event-publisher.spec.ts`;
  CT-07 `test/integration/game-fake.spec.ts`.
- **Xong khi (mốc M1):** CT-07 — chơi trọn một ván 6 người trên 1 node.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-04a` FakeActionLog (**làm đầu tiên**, cùng ngữ nghĩa bản thật) | 1.5 | UT-M8-04 |
| ☑ | `KR-04b` EventPublisher: emit kèm offset, history, quyền xem theo player | 2 | UT-M8-01 |
| ☑ | `KR-04c` GameGateway (NestJS `/game`, room `game`, `player:<id>`, `wolves`) | 2.5 | UT-M8-01 |
| ☑ | `KR-04d` `createApp` (bootstrap/app.ts) + client CLI | 2.5 | — |
| ☑ | `KR-04e` CT-07 ván 6 người trên FakeActionLog | 1.5 | CT-07 |

## KR-05 · CommandForwarder + publish trên cụm — 6/12 · ghép với Qbao
- **File:** `src/gateway/command-forwarder.ts`
- **FR:** M1-06, M1-08, M8-05
- **Không chờ QB-03/07:** nhận `ActionLogPort` + `ForwardPort` ([src/shared/ports/forward.port.ts](../src/shared/ports/forward.port.ts)) qua constructor,
  test với bản giả + fake timer. Cài `hooks.lookupProcessed` trong `src/bootstrap/app.ts` (kiểu ở `hooks.port.ts`).
- **Làm:** nếu node là GM và `ready` → `actionLog.propose()`; nếu không → `forward.forward(leaderId, cmd)`; `NOT_LEADER`/`NOT_READY`/timeout → hỏi `WhoIsGM`, thử lại mỗi 200 ms tối đa 5 s (ADR-05). Có offset → `waitApplied(offset)` rồi mới ack client (read-your-writes). Cung cấp `lookupProcessed(requestId)` cho `ForwardHandler` của Qbao.
- **Test bắt buộc:** UT-M8-02 `test/unit/gateway/command-forwarder.spec.ts`; CT-08 `test/integration/game-cluster.spec.ts` (chung file với CT-09/CT-10: cùng kịch bản và bản chạy tham chiếu)
  (dùng `ClusterHarness` của QB-09a, không sửa harness — thiếu gì thì nhắn Qbao).
- Khi `onRoleChanged` cho thấy không có GM > 1 s → emit `ClusterStatus{waiting}` cho client của node này.
- **Xong khi:** UT-M8-02 xanh và CT-08 xanh.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-05a` CommandForwarder: GM ready → propose, backup → forward | 2 | UT-M8-02 |
| ☑ | `KR-05b` Retry: NOT_LEADER/NOT_READY/timeout → WhoIsGM, 200 ms, tối đa 5 s | 2 | UT-M8-02 |
| ☑ | `KR-05c` `waitApplied(offset)` rồi mới ack; ClusterStatus `waiting` | 1.5 | UT-M8-02 |
| ☑ | `KR-05d` `lookupProcessed` cho ForwardHandler | 1 | UT-M8-02 |
| ☑ | `KR-05e` CT-08 trên ClusterHarness của Qbao | 2 | CT-08 |

## KR-06 · requestId + clientSeq + token + Resume — 7/12
- **File:** `src/gateway/token.service.ts`, `scripts/client-cli.ts`
- **FR:** M8-02…04; NFR-SEC-01, CON-02
- **Làm:** token `randomBytes(16).toString('hex')`, log chỉ giữ sha256 (ADR-06). Client giữ `pendingUnacked`; mất socket → node kế tiếp → `resume{playerId, token, lastOffset}` → gửi lại pending cùng requestId. Node trả bù sự kiện `offset > lastOffset` mà player được phép thấy.
- **Test bắt buộc:** UT-M8-03 `test/unit/gateway/token.service.spec.ts` (có resume với token sai); CT-10 `test/integration/game-cluster.spec.ts`.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-06a` TokenService: sinh token, chỉ lưu sha256, kiểm token | 1.5 | UT-M8-03 |
| ☑ | `KR-06b` Resume: trả bù sự kiện `offset > lastOffset` được phép xem | 2 | UT-M8-03 |
| ☑ | `KR-06c` Client: `pendingUnacked`, đổi node, gửi lại cùng requestId | 1.5 | — |
| ☑ | `KR-06d` CT-10 retry qua 2 GM | 1.5 | CT-10 |

## KR-07 · PhaseController: barrier + phục hồi sau failover — 8/12 ⭐
- **File:** `src/game/phase-controller.ts`
- **FR:** M6-01, M6-02, M6-04, M7-06; NFR-CON-05
- **Làm:** chỉ hoạt động khi node là GM **và** `ready`.
  - Sau mỗi entry commit: nếu pha mở và đủ hành động của mọi vai còn sống → propose `PhaseClosed{all}`.
  - Timer deadline cục bộ (ADR-04) → propose `PhaseClosed{timeout}`.
  - Sau `PhaseClosed` commit → tính `NightResolved` / `VoteTallied` → propose; sau đó → `PhaseStarted` kế tiếp hoặc `GameEnded`.
  - `onBecameLeader()` (gọi sau NoOp commit, ADR-03): đọc state, làm tiếp bước còn dở (pha mở → đặt timer; PhaseClosed thiếu kết quả → tính lại; kết quả có nhưng chưa PhaseStarted → propose).
  - Gọi `snapshots.save()` (`SnapshotPort` trong hooks.port.ts) khi apply `PhaseStarted`. Không chờ QB-08: test bằng bản giả ghi vào mảng.
  - Hook test `killAfter(entryType)` để demo bước 4.
- **Test bắt buộc:** UT-M6-01, UT-M6-02 `test/unit/game/phase-controller.spec.ts` (FakeActionLog + `jest.useFakeTimers()`);
  CT-09 `test/integration/game-cluster.spec.ts` (kill GM sau PhaseClosed trước NightResolved, chạy 50 seed).

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-07a` PhaseController: đủ hành động → `PhaseClosed{all}`, chỉ khi GM ready | 2 | UT-M6-01 |
| ☑ | `KR-07b` Deadline timer cục bộ → `PhaseClosed{timeout}` | 1 | UT-M6-01 |
| ☑ | `KR-07c` Sau PhaseClosed: tính `NightResolved`/`VoteTallied` → `PhaseStarted`/`GameEnded` | 2 | UT-M6-01 |
| ☑ | `KR-07d` `onBecameLeader`: phục hồi 3 trạng thái dở | 3 | UT-M6-02 |
| ☑ | `KR-07e` Hook snapshot, `killAfter(entryType)` | 1 | UT-M6-02 |
| ☑ | `KR-07f` CT-09 (50 seed) | 2 | CT-09 |

## KR-08 · HTTP admin + Admin CLI + Docker Compose — 9/12
- **File:** `src/admin/admin.controller.ts`, `Dockerfile`, `docker-compose.yml`, `scripts/admin/index.ts` (bộ chia lệnh),
  `scripts/admin/faults.ts` (lệnh tiêm lỗi). `scripts/admin/status.ts` (`status/watch`) là của Qbao — `index.ts` chỉ import và gọi.
- **FR:** M9-01…04
- **Làm:** endpoint docs/08 §8.3, gọi vào `FaultInjectorPort` (nhận qua constructor; test bằng bản giả, không chờ QB-02). `partition` trong CLI: `admin partition 1,2,3 4,5` → gửi cho từng node danh sách reachable. Compose: 5 service, `NODE_ID`, volume `./data/node-i`, cổng 300x/400x/500x.
- **Test bắt buộc:** UT-M9-01 `test/unit/admin/admin.controller.spec.ts`.
- **Xong khi:** `docker compose up` trên máy sạch, chơi được bằng CLI, kill được GM bằng admin.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-08a` AdminController (endpoint docs/08 §8.3) | 2 | UT-M9-01 |
| ☑ | `KR-08b` `scripts/admin/index.ts` + `faults.ts` (partition, delay, drop, kill) | 1.5 | — |
| ☐ | `KR-08c` Dockerfile + docker-compose 5 node | 2 | — |

## KR-09 · Bot + đo số liệu — 10/12
- **File:** `scripts/bots.ts`, `scripts/measure.ts`
- Không cần unit test (task đo). Bot và script đo phải in seed để chạy lại được.
- **FR:** M9-05
- **Làm:** bot tự join và hành động ngẫu nhiên có seed; tuỳ chọn retry 30%. Đo CH-04 (PERF-01), CH-05 (CON-02), kiểm hash sau mỗi pha (CON-04), CT-09 trên Docker (CON-05). Ghi `report/measurements.csv`.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `KR-09a` Bot có seed, retry 30% | 2 | — |
| ☐ | `KR-09b` `measure.ts`: CH-04, CH-05, kiểm hash từng pha, CT-09 trên Docker | 2 | — |

## KR-10 · (Could) Stats service + 2PC — 10/12, chỉ khi M3 đạt sớm
- **File:** `src/stats/stats.service.ts`, `src/stats/two-phase-coordinator.ts`
- **FR:** M6-05
- **Làm:** theo sequence 7.10. Stats là tiến trình riêng, file `stats-data.json`, có cờ `--reject` để demo ABORT.
- **Test bắt buộc:** UT-M6-03 `test/unit/stats/two-phase-coordinator.spec.ts`.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☐ | `KR-10a` Stats participant (file, `--reject`) | 2 | UT-M6-03 |
| ☑ | `KR-10b` TwoPhaseCoordinator (prepare/commit/abort, ghi quyết định) | 3 | UT-M6-03 |

## KR-11 · Báo cáo + slide + video — 10–12/12
- Không có code, không cần test.
- Viết các chương được giao trong [report/README.md](../report/README.md). Slide phần 1–2, 7–9. Quay video dự phòng ngày 11/12. Diễn tập demo bước 1, 2, 4, 7.

---

### Checklist tự kiểm trước khi bảo vệ
- [ ] Giải thích vì sao 2PC không dùng giữa GM và backup (Ch7) và dùng ở đâu cho đúng.
- [ ] Giải thích vì sao Lamport không dùng để sắp thứ tự hành động (Ch4) và dùng để làm gì.
- [ ] Ví dụ cần clientSeq ngoài requestId.
- [ ] Vì sao kiểm luật phải nằm trong apply (ADR-02).
- [ ] Trả lời được câu hỏi về bầu cử, NoOp, log matching (phần của Qbao).
