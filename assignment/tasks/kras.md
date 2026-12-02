# Task của Kras — game, client, demo (M5, M6, M7, M8, M9, Could)

Bạn sở hữu mọi thứ người chơi và giám khảo **nhìn thấy**, cộng với phần "kết quả đêm nguyên tử".
Đọc trước: [docs/02-use-cases.md](../docs/02-use-cases.md), [docs/05-data-model.md](../docs/05-data-model.md),
[docs/06-state-machines.md](../docs/06-state-machines.md), [docs/12-design-decisions.md](../docs/12-design-decisions.md),
mục 7–9 thiết kế v2.

Quy tắc vàng: **`src/game/` không import `transport/`, `cluster/`, `replication/`** ngoài
`ActionLogPort` và `LogEntry`. `apply` không gọi `Date.now()`, `Math.random()`.

Branch: `kr/<task-id>-<tên-ngắn>`, ví dụ `kr/03-night-resolver`.

---

## KR-00 · Chốt hợp đồng với Qbao — 2/12 · cả hai
- Duyệt [src/game/entries.ts](../src/game/entries.ts) (bạn sở hữu) và [src/replication/action-log.port.ts](../src/replication/action-log.port.ts).
- **Xong khi:** PR `chore/contracts` được cả hai approve.

## KR-01 · LamportClock (+ VectorClock Could) — 3/12
- **File:** `src/clock/lamport.ts`, `src/clock/vector-clock.ts`
- **FR:** M5-03, M5-05
- **Làm:** `tick()`, `onReceive(remote) = max(local, remote) + 1`, `now()`. Logger pino con gắn `{nodeId, term, lamport}` vào mọi dòng. Giao sớm cho Qbao dùng trong `RpcClient`.
- **Test:** UT-M5-01.

## KR-02 · GameState + apply + hash — 3–4/12 ⭐
- **File:** `src/game/game-state.ts`, `src/game/state-machine.ts`, `src/game/role-assigner.ts`, `src/game/hash.ts`
- **FR:** M7-01…04, M5-01, M5-02
- **Làm:**
  - `apply(state, entry): {state, result, events}` — thuần, không mutate input (dùng structuredClone hoặc immer).
  - Dedup trong apply: `processed[requestId]` có rồi → trả result cũ, không đổi state. `clientSeq ≤ clientSeq[clientId]` → `Rejected(STALE)`. Mọi entry có requestId đều được ghi vào `processed` (kể cả Rejected) — ADR-02.
  - Kiểm luật: đúng pha, pha chưa đóng, actor còn sống, đúng vai, target hợp lệ, Bảo vệ không bảo vệ cùng người 2 đêm liền.
  - `RoleAssigner.assign(sortedPlayerIds, seed)`: PRNG có seed (mulberry32) + Fisher–Yates; 5–7 người: 1 Sói; 8–10: 2 Sói.
  - `hash(state)`: sha256 của canonical JSON (sắp key, Map → mảng sắp).
- **Test:** UT-M5-02, UT-M7-01, UT-M7-06, UT-M7-07 (property test với fast-check: replay hai lần cùng hash).

## KR-03 · NightResolver, VoteTallier, WinChecker — 4–5/12
- **File:** `src/game/night-resolver.ts`, `src/game/vote-tallier.ts`, `src/game/win-checker.ts`
- **FR:** M6-03, M7-05, M7-07, M7-08
- **Làm:** hàm thuần trên state tại thời điểm `PhaseClosed`. Nhiều Sói chọn khác nhau → lấy NightAction Sói có offset lớn nhất. Hoà phiếu → `null`.
- **Test:** UT-M7-02…05, đặc biệt UT-M7-03 (hoán vị thứ tự action → cùng kết quả: chứng minh hành động đêm giao hoán, P6).

## KR-04 · FakeActionLog + Gateway + Client CLI trên 1 node — 5/12
- **File:** `src/replication/fake-action-log.ts`, `src/gateway/game.gateway.ts`, `src/gateway/event-publisher.ts`, `scripts/client-cli.ts`
- **FR:** M8-01, M8-06, M8-07
- **Làm:**
  - `FakeActionLog`: propose → gán offset tăng dần → gọi onCommitted đồng bộ.
  - NestJS `@WebSocketGateway` namespace `/game` theo docs/08 §8.2. Mỗi socket sau join/resume `join` vào room `game`, `player:<id>`, (`wolves` nếu là Sói).
  - `EventPublisher`: nhận `events` từ apply, emit kèm offset, giữ `history` để Resume.
  - Client CLI (readline + socket.io-client): lệnh `join <tên>`, `start`, `kill|protect|inspect <tên>`, `vote <tên>`, `state`; in sự kiện có màu; lưu `playerId/token/lastOffset` vào `~/.wolfnet-<name>.json`.
- **Xong khi (mốc M1):** CT-07 — chơi trọn một ván 6 người trên 1 node.

## KR-05 · CommandForwarder + publish trên cụm — 6/12 · ghép với Qbao
- **File:** `src/gateway/command-forwarder.ts`
- **FR:** M1-06, M1-08, M8-05
- **Làm:** nếu node là GM và `ready` → `actionLog.propose()`; nếu không → `ForwardStub.forward(leaderId, cmd)`; `NOT_LEADER`/`NOT_READY`/timeout → hỏi `WhoIsGM`, thử lại mỗi 200 ms tối đa 5 s (ADR-05). Có offset → `waitApplied(offset)` rồi mới ack client (read-your-writes). Cung cấp `lookupProcessed(requestId)` cho `ForwardHandler` của Qbao.
- Khi `onRoleChanged` cho thấy không có GM > 1 s → emit `ClusterStatus{waiting}` cho client của node này.
- **Xong khi:** CT-08 xanh.

## KR-06 · requestId + clientSeq + token + Resume — 7/12
- **File:** `src/gateway/token.service.ts`, `scripts/client-cli.ts`
- **FR:** M8-02…04; NFR-SEC-01, CON-02
- **Làm:** token `randomBytes(16).toString('hex')`, log chỉ giữ sha256 (ADR-06). Client giữ `pendingUnacked`; mất socket → node kế tiếp → `resume{playerId, token, lastOffset}` → gửi lại pending cùng requestId. Node trả bù sự kiện `offset > lastOffset` mà player được phép thấy.
- **Test:** UT-M8-01, CT-10, test resume với token sai.

## KR-07 · PhaseController: barrier + phục hồi sau failover — 8/12 ⭐
- **File:** `src/game/phase-controller.ts`
- **FR:** M6-01, M6-02, M6-04, M7-06; NFR-CON-05
- **Làm:** chỉ hoạt động khi node là GM **và** `ready`.
  - Sau mỗi entry commit: nếu pha mở và đủ hành động của mọi vai còn sống → propose `PhaseClosed{all}`.
  - Timer deadline cục bộ (ADR-04) → propose `PhaseClosed{timeout}`.
  - Sau `PhaseClosed` commit → tính `NightResolved` / `VoteTallied` → propose; sau đó → `PhaseStarted` kế tiếp hoặc `GameEnded`.
  - `onBecameLeader()` (gọi sau NoOp commit, ADR-03): đọc state, làm tiếp bước còn dở (pha mở → đặt timer; PhaseClosed thiếu kết quả → tính lại; kết quả có nhưng chưa PhaseStarted → propose).
  - Gọi snapshot (QB-08) khi apply `PhaseStarted`.
  - Hook test `killAfter(entryType)` để demo bước 4.
- **Test:** CT-09 (kill GM sau PhaseClosed trước NightResolved, chạy 50 seed).

## KR-08 · HTTP admin + Admin CLI + Docker Compose — 9/12
- **File:** `src/admin/admin.controller.ts`, `Dockerfile`, `docker-compose.yml`, `scripts/admin-cli.ts` (lệnh tiêm lỗi; `status/watch` là của Qbao)
- **FR:** M9-01…04
- **Làm:** endpoint docs/08 §8.3, gọi vào `FaultInjector` của Qbao. `partition` trong CLI: `admin partition 1,2,3 4,5` → gửi cho từng node danh sách reachable. Compose: 5 service, `NODE_ID`, volume `./data/node-i`, cổng 300x/400x/500x.
- **Xong khi:** `docker compose up` trên máy sạch, chơi được bằng CLI, kill được GM bằng admin.

## KR-09 · Bot + đo số liệu — 10/12
- **File:** `scripts/bots.ts`, `scripts/measure.ts`
- **FR:** M9-05
- **Làm:** bot tự join và hành động ngẫu nhiên có seed; tuỳ chọn retry 30%. Đo CH-04 (PERF-01), CH-05 (CON-02), kiểm hash sau mỗi pha (CON-04), CT-09 trên Docker (CON-05). Ghi `report/measurements.csv`.

## KR-10 · (Could) Stats service + 2PC — 10/12, chỉ khi M3 đạt sớm
- **File:** `src/stats/stats.service.ts`, `src/stats/two-phase-coordinator.ts`
- **FR:** M6-05
- **Làm:** theo sequence 7.10. Stats là tiến trình riêng, file `stats-data.json`, có cờ `--reject` để demo ABORT.

## KR-11 · Báo cáo + slide + video — 10–12/12
- Viết các chương được giao trong [report/README.md](../report/README.md). Slide phần 1–2, 7–9. Quay video dự phòng ngày 11/12. Diễn tập demo bước 1, 2, 4, 7.

---

### Checklist tự kiểm trước khi bảo vệ
- [ ] Giải thích vì sao 2PC không dùng giữa GM và backup (Ch7) và dùng ở đâu cho đúng.
- [ ] Giải thích vì sao Lamport không dùng để sắp thứ tự hành động (Ch4) và dùng để làm gì.
- [ ] Ví dụ cần clientSeq ngoài requestId.
- [ ] Vì sao kiểm luật phải nằm trong apply (ADR-02).
- [ ] Trả lời được câu hỏi về bầu cử, NoOp, log matching (phần của Qbao).
