# Task của Qbao — lõi cụm (M1, M2, M3, M4)

Bạn sở hữu phần "đúng" của hệ thống: nếu tầng này sai thì game dù đúng luật vẫn ra hai kết quả.
Đọc trước: [docs/03-architecture.md](../docs/03-architecture.md), [docs/08-protocol.md](../docs/08-protocol.md),
mục 5–6 thiết kế v2, và bài báo Raft (Ongaro & Ousterhout 2014) mục 5.1–5.4, Hình 2 và Hình 8.

Branch: `qb/<task-id>-<tên-ngắn>`, ví dụ `qb/05-election`.

---

## QB-00 · Chốt hợp đồng với Kras — 2/12 · cả hai
- Duyệt [src/replication/action-log.port.ts](../src/replication/action-log.port.ts), [src/shared/envelope.ts](../src/shared/envelope.ts), [src/shared/status.ts](../src/shared/status.ts).
- Duyệt cùng Kras [src/game/entries.ts](../src/game/entries.ts) (bạn chỉ cần biết `type` và `requestId/clientId/clientSeq`).
- **Xong khi:** hai người cùng approve PR `chore/contracts`.

## QB-01 · Codec + TcpTransport — 3/12
- **File:** `src/transport/codec.ts`, `src/transport/tcp-transport.ts`
- **FR:** M1-01, M1-02
- **Làm:**
  - `LengthPrefixCodec`: `encode(env) → Buffer` (`writeUInt32BE` + JSON); `Decoder.push(chunk) → Envelope[]` giữ buffer dở dang; từ chối frame > 4 MB.
  - `TcpTransport implements TransportPort`: `net.createServer` trên `rpcPort`; mỗi peer một socket đi ra, tự nối lại backoff 100 ms → 1 s; nhận envelope từ bất kỳ socket nào.
  - Mọi message đi qua `FaultInjector.shouldDeliver(from, to)` trước khi gửi **và** khi nhận.
- **Test:** UT-M1-01 (nhiều frame trong một chunk, frame bị cắt đôi).
- **Xong khi:** 2 tiến trình gửi 10 000 envelope cho nhau không mất, không lỗi parse.

## QB-02 · InMemoryNetwork + FaultInjector — 3/12
- **File:** `src/transport/in-memory-transport.ts`, `src/transport/fault-injector.ts`
- **FR:** M1-09; NFR-MNT-01
- **Làm:** `InMemoryNetwork.register(id, transport)`, `deliver(from, to, env)` qua `setTimeout(delay)`; `partition(groups)`, `heal()`, `setDrop(pct)`, `setDelay(ms)`; random có seed (để test lặp lại được). `FaultInjector` dùng chung cho TCP: `dropRate`, `delayMs`, `reachable: Set<number> | null`, `paused`.
- **Test:** UT-M1-03.
- **Xong khi:** Kras có thể dựng 5 node trong test bằng 3 dòng: `const net = new InMemoryNetwork(seed); ...`.

## QB-03 · RpcClient / RpcServer / stub — 4/12
- **File:** `src/transport/rpc.ts`, `src/transport/stubs.ts`
- **FR:** M1-03, M1-05, M1-07
- **Làm:**
  - `RpcClient.call(to, type, payload, timeoutMs)`: sinh `requestId`, gắn `term` hiện tại và `lamport = clock.tick()`, chờ reply có `replyTo` khớp; timeout → reject `RpcTimeout`.
  - `RpcServer.register(type, handler)`: khi nhận → `clock.onReceive(env.lamport)` → **quy tắc term** (docs/08 §8.1) → gọi handler → gửi reply.
  - Stub có kiểu: `ElectionStub.requestVote`, `ReplicationStub.appendEntries`, `ForwardStub.forward`, `ForwardStub.whoIsGM`.
- **Phụ thuộc:** KR-01 (`LamportClock`) — nếu chưa có, dùng tạm `{tick: () => 0, onReceive: () => 0}`.
- **Test:** UT-M1-02.

## QB-04 · MetaStore + LogStore có fsync — 4/12
- **File:** `src/cluster/meta-store.ts`, `src/replication/log-store.ts`
- **FR:** M3-02, M4-01, M4-08
- **Làm:**
  - `MetaStore.save()`: ghi `meta.json.tmp` → `fh.sync()` → `rename` → fsync thư mục. `currentTerm` không bao giờ giảm (assert).
  - `LogStore`: nạp `log.jsonl` khi khởi động (bỏ dòng cuối nếu dở dang do crash); `append(entries)` dùng `appendFile` + `fh.sync()`; `truncateFrom(offset)` ghi lại toàn bộ file tạm rồi `rename` (log nhỏ, chấp nhận O(n)); offset bắt đầu từ 1, `termAt(0) = 0`.
- **Test:** UT-M3-03, UT-M4-01 (kill giữa chừng: tạo file có dòng cuối cắt dở).

## QB-05 · Bầu GM theo term — 5/12 ⭐
- **File:** `src/cluster/election-timer.ts`, `src/cluster/consensus.ts`
- **FR:** M2-01, M2-02, M3-01…05, M3-07
- **Làm:**
  - `ElectionTimer`: `reset()` chọn lại ngẫu nhiên 1 500–3 000 ms; tiêm được clock giả.
  - `ConsensusModule.onElectionTimeout()`: `term++`, `votedFor = self`, **await** `meta.save()`, gửi RequestVote song song; đếm phiếu chỉ khi reply cùng term; đủ ⌊N/2⌋+1 → `becomeLeader()`.
  - `handleRequestVote`: 3 điều kiện (term, chưa bầu ai khác, log đủ mới — so `lastLogTerm` trước rồi `lastLogOffset`); chấp thuận → `votedFor = c`, **await fsync**, reset timer, rồi mới trả lời.
  - Check-quorum: GM ghi lần cuối nghe từng peer; mỗi election timeout nếu < đa số (tính cả mình) → `stepDown()` và phát `onRoleChanged`.
  - `onRoleChanged` cho Kras biết GM / "đang chờ".
- **Test:** UT-M3-01, UT-M3-02, CT-01, CT-03 (kịch bản 7.7), CT-05.
- **Xong khi:** 1 000 lần chạy CT-01 với seed khác nhau đều có đúng 1 GM / term.

## QB-06 · AppendEntries, commit theo term, NoOp — 5/12 ⭐
- **File:** `src/replication/replication.service.ts`
- **FR:** M3-06, M4-01…04
- **Làm:**
  - GM: `nextOffset[p] = lastOffset + 1`, `matchOffset[p] = 0` khi lên GM; append `NoOp{term}` ngay; gửi AppendEntries mỗi 300 ms hoặc ngay khi có entry mới (gom tối đa 50 entry/lần).
  - Bị từ chối → dùng `conflictTerm/conflictOffset` lùi `nextOffset` rồi gửi lại.
  - `advanceCommit()`: quy tắc docs/08 §8.1 (chỉ entry `term == currentTerm`). Commit xong → `applyCommitted()` gọi lần lượt các handler `onCommitted` theo offset tăng dần, **không bao giờ bỏ qua hay lặp offset**.
  - Backup: quy tắc 7 bước docs/08 §8.1.
  - `ready` = NoOp của term mình đã commit. `propose()` khi chưa `ready` → reject `NOT_READY`.
- **Test:** UT-M4-02, UT-M4-03, CT-02, CT-04, CT-06.

## QB-07 · RaftActionLog + Forward + WhoIsGM — 6/12 · ghép với Kras
- **File:** `src/replication/raft-action-log.ts`, `src/replication/forward.handler.ts`
- **FR:** M1-05, M1-08, M4-03, M4-07
- **Làm:**
  - `RaftActionLog implements ActionLogPort`: `propose()` trên GM → append + chờ commit → resolve `{offset, term}`; trên backup → reject `NOT_LEADER{leaderId}` (việc forward là của Kras ở `CommandForwarder`).
  - `ForwardHandler` (chạy trên GM): nhận `Forward`; nếu `requestId` đang chờ commit → gắn vào cùng promise (không append lần hai); nếu đã commit → hỏi `GameStateMachine` qua callback `lookupProcessed(requestId)` (Kras cung cấp) và trả kết quả cũ.
  - `WhoIsGM` trả `{leaderId, term}` từ state hiện tại.
- **Xong khi:** CT-08 chạy cùng Kras.

## QB-08 · Snapshot + khởi động lại — 7/12
- **File:** `src/replication/snapshot-store.ts`, `src/main.ts` (phần bootstrap)
- **FR:** M4-05, M4-06; NFR-FT-02
- **Làm:** Kras gọi `snapshotStore.save({lastIncludedOffset, lastIncludedTerm, state, stateHash})` khi apply `PhaseStarted` (cuối pha trước). Khởi động: nạp snapshot (kiểm hash) → replay log từ `lastIncludedOffset + 1` tới `meta.commitOffset` qua `onCommitted` → vào Backup. Không cắt log.
- **Test:** kịch bản 7.9 trên InMemory (node restart = tạo lại object từ cùng thư mục).

## QB-09 · Kiểm tra bất biến + test cụm — 7–8/12
- **File:** `test/integration/cluster-harness.ts`, `test/integration/*.spec.ts`
- **Làm:** `ClusterHarness` dựng N node trên InMemoryNetwork với thư mục tạm; `assertInvariants()` 4 bất biến docs/10 §10.2; chạy sau mỗi tick trong mọi CT.
- **Xong khi:** CT-01…06 xanh, mỗi CT chạy ≥ 50 seed trong CI cục bộ < 60 s.

## QB-10 · Admin watch + gộp log Lamport — 9/12
- **File:** `scripts/admin-cli.ts` (lệnh `status`, `watch`), `scripts/merge-logs.ts`
- **FR:** M5-04, M9-03
- **Làm:** `watch` gọi `/status` 5 node mỗi 500 ms, in bảng (node, role, term, leader, commit, hash 8 ký tự), tô màu GM. `merge-logs` đọc `/log` của 5 node, sắp theo `(lamport, nodeId)`, in một dòng thời gian.
- **Phụ thuộc:** KR-08 (HTTP admin).

## QB-11 · Đo số liệu — 10/12
- CH-01 (AV-01), CH-02 (AV-02), CH-03 (CON-03/04), CH-06, CH-07. Ghi `report/measurements.csv`, vẽ biểu đồ p50/p95.

## QB-12 · Báo cáo + slide — 10–12/12
- Viết các chương được giao trong [report/README.md](../report/README.md). Slide phần 3–6. Diễn tập demo bước 0, 3, 5, 6.

---

### Checklist tự kiểm trước khi bảo vệ
- [ ] Giải thích được vì sao fsync `votedFor` trước khi trả lời.
- [ ] Vẽ lại tay kịch bản Hình 8 Raft và vì sao cần NoOp.
- [ ] Giải thích log matching bằng quy nạp (2 câu).
- [ ] Giải thích CAP/FLP cho cụm này.
- [ ] Trả lời được câu hỏi về NightResolved và requestId (phần của Kras).
