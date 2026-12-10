# Task của Qbao — lõi cụm (M1, M2, M3, M4)

Bạn sở hữu phần "đúng" của hệ thống: nếu tầng này sai thì game dù đúng luật vẫn ra hai kết quả.
Đọc trước: [docs/03-architecture.md](../docs/03-architecture.md), [docs/08-protocol.md](../docs/08-protocol.md),
mục 5–6 thiết kế v2, và bài báo Raft (Ongaro & Ousterhout 2014) mục 5.1–5.4, Hình 2 và Hình 8.

Branch: `qb/<task-id>-<tên-ngắn>`, ví dụ `qb/05b-request-vote` (subtask) hoặc `qb/05-election`.

**Mọi task có code đều phải kèm test** (mục "Test bắt buộc"), tên test bắt đầu bằng ID, đặt đúng thư mục
`test/unit/<tầng>/` hoặc `test/integration/`. CI chạy `npm run test:ci`: test kiến trúc AT-* + coverage
≥ 80% dòng cho mỗi file trong `src/{transport,cluster,replication}`. Thiếu test → CI đỏ, Claude báo ❌.
Bạn chỉ sửa file trong bảng "Ai sở hữu file nào" ở [README.md](README.md#ai-sở-hữu-file-nào); cần sửa file của Kras → nhắn trước.

---

## QB-00 · Chốt hợp đồng với Kras — 2/12 · cả hai
- Duyệt [src/shared/ports/action-log.port.ts](../src/shared/ports/action-log.port.ts), [src/shared/types/envelope.ts](../src/shared/types/envelope.ts), [src/shared/types/status.ts](../src/shared/types/status.ts).
- Duyệt cùng Kras [src/shared/types/entries.ts](../src/shared/types/entries.ts) (bạn chỉ cần biết `type` và `requestId/clientId/clientSeq`).
- **Xong khi:** hai người cùng approve PR `chore/contracts`.

## QB-01 · Codec + TcpTransport — 3/12
- **File:** `src/transport/codec.ts`, `src/transport/tcp-transport.ts`
- **FR:** M1-01, M1-02
- **Làm:**
  - `LengthPrefixCodec`: `encode(env) → Buffer` (`writeUInt32BE` + JSON); `Decoder.push(chunk) → Envelope[]` giữ buffer dở dang; từ chối frame > 4 MB.
  - `TcpTransport implements TransportPort`: `net.createServer` trên `rpcPort`; mỗi peer một socket đi ra, tự nối lại backoff 100 ms → 1 s; nhận envelope từ bất kỳ socket nào.
  - Mọi message đi qua `FaultInjector.shouldDeliver(from, to)` trước khi gửi **và** khi nhận.
- **Test bắt buộc:** UT-M1-01 `test/unit/transport/codec.spec.ts` (nhiều frame trong một chunk, frame bị cắt đôi, frame > 4 MB);
  UT-M1-04 `test/unit/transport/tcp-transport.spec.ts` (cổng 0 trên loopback, không dùng cổng cố định).
- **Xong khi:** 2 tiến trình gửi 10 000 envelope cho nhau không mất, không lỗi parse.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-01a` Codec: encode, Decoder.push (nhiều frame, frame cắt đôi), từ chối > 4 MB | 1.5 | UT-M1-01 |
| ☑ | `QB-01b` TcpTransport: server, socket đi ra, nối lại backoff, gọi FaultInjector | 2.5 | UT-M1-04 |

## QB-02 · InMemoryNetwork + FaultInjector — 3/12
- **File:** `src/transport/in-memory-transport.ts`, `src/transport/fault-injector.ts` (lớp cài `FaultInjectorPort` trong [src/shared/ports/fault-injector.port.ts](../src/shared/ports/fault-injector.port.ts))
- **FR:** M1-09; NFR-MNT-01
- **Làm:** `InMemoryNetwork.register(id, transport)`, `deliver(from, to, env)` qua `setTimeout(delay)`; `partition(groups)`, `heal()`, `setDrop(pct)`, `setDelay(ms)`; random có seed (để test lặp lại được). `FaultInjector` dùng chung cho TCP: `dropRate`, `delayMs`, `reachable: Set<number> | null`, `paused`.
- **Test bắt buộc:** UT-M1-03 `test/unit/transport/in-memory-transport.spec.ts`, UT-M1-05 `test/unit/transport/fault-injector.spec.ts`.
- **Xong khi:** Kras có thể dựng 5 node trong test bằng 3 dòng: `const net = new InMemoryNetwork(seed); ...`.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-02a` FaultInjector: dropRate, delay, reachable, paused, `shouldDeliver` | 1 | UT-M1-05 |
| ☑ | `QB-02b` InMemoryNetwork + InMemoryTransport: seed, delay, partition, heal | 2 | UT-M1-03 |

## QB-03 · RpcClient / RpcServer / stub — 4/12
- **File:** `src/transport/rpc.ts`, `src/transport/stubs.ts`
- **FR:** M1-03, M1-05, M1-07
- **Làm:**
  - `RpcClient.call(to, type, payload, timeoutMs)`: sinh `requestId`, gắn `term` hiện tại và `lamport = clock.tick()`, chờ reply có `replyTo` khớp; timeout → reject `RpcTimeout`.
  - `RpcServer.register(type, handler)`: khi nhận → `clock.onReceive(env.lamport)` → **quy tắc term** (docs/08 §8.1) → gọi handler → gửi reply.
  - Stub có kiểu: `ElectionStub.requestVote`, `ReplicationStub.appendEntries`; `ForwardStub implements ForwardPort`
    ([src/shared/ports/forward.port.ts](../src/shared/ports/forward.port.ts) — hợp đồng đã chốt, Kras code KR-05 trên bản giả của nó).
- **Không chờ ai:** nhận `LogicalClock` (interface trong `src/shared/ports/clock.port.ts`) qua constructor; test dùng clock giả
  `{tick: () => 0, onReceive: () => 0, now: () => 0}`. Khi KR-01 merge thì bootstrap truyền bản thật.
- **Test bắt buộc:** UT-M1-02 `test/unit/transport/rpc.spec.ts` (dùng InMemory transport + fake timer; có case reply muộn và `forward` timeout → `{ok:false, reason:'TIMEOUT'}`).

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-03a` RpcClient: sinh requestId, ghép reply, timeout, bỏ reply muộn | 2 | UT-M1-02 |
| ☑ | `QB-03b` RpcServer: register handler, `onReceive` clock, quy tắc term, gửi reply | 1.5 | UT-M1-02 |
| ☑ | `QB-03c` Stub có kiểu (Election, Replication, Forward cài `ForwardPort`) | 1 | UT-M1-02 |

## QB-04 · MetaStore + LogStore có fsync — 4/12
- **File:** `src/cluster/meta-store.ts`, `src/replication/log-store.ts`
- **FR:** M3-02, M4-01, M4-08
- **Làm:**
  - `MetaStore.save()`: ghi `meta.json.tmp` → `fh.sync()` → `rename` → fsync thư mục. `currentTerm` không bao giờ giảm (assert).
  - `LogStore`: nạp `log.jsonl` khi khởi động (bỏ dòng cuối nếu dở dang do crash); `append(entries)` dùng `appendFile` + `fh.sync()`; `truncateFrom(offset)` ghi lại toàn bộ file tạm rồi `rename` (log nhỏ, chấp nhận O(n)); offset bắt đầu từ 1, `termAt(0) = 0`.
- **Test bắt buộc:** UT-M3-03 `test/unit/cluster/meta-store.spec.ts`; UT-M4-01 `test/unit/replication/log-store.spec.ts`
  (kill giữa chừng: tạo file có dòng cuối cắt dở). Dùng thư mục tạm `fs.mkdtemp`, xoá sau test.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-04a` MetaStore: ghi tmp → fsync → rename → fsync thư mục, term không giảm | 1.5 | UT-M3-03 |
| ☑ | `QB-04b` LogStore: nạp `log.jsonl`, bỏ dòng cuối dở dang, `append` + fsync | 2 | UT-M4-01 |
| ☑ | `QB-04c` LogStore: `termAt`, `truncateFrom` (ghi tmp + rename) | 1 | UT-M4-01 |

## QB-05 · Bầu GM theo term — 5/12 ⭐
- **File:** `src/cluster/election-timer.ts`, `src/cluster/consensus.ts`
- **FR:** M2-01, M2-02, M3-01…05, M3-07
- **Làm:**
  - `ElectionTimer`: `reset()` chọn lại ngẫu nhiên 1 500–3 000 ms; tiêm được clock giả.
  - `ConsensusModule.onElectionTimeout()`: `term++`, `votedFor = self`, **await** `meta.save()`, gửi RequestVote song song; đếm phiếu chỉ khi reply cùng term; đủ ⌊N/2⌋+1 → `becomeLeader()`.
  - `handleRequestVote`: 3 điều kiện (term, chưa bầu ai khác, log đủ mới — so `lastLogTerm` trước rồi `lastLogOffset`); chấp thuận → `votedFor = c`, **await fsync**, reset timer, rồi mới trả lời.
  - Check-quorum: GM ghi lần cuối nghe từng peer; mỗi election timeout nếu < đa số (tính cả mình) → `stepDown()` và phát `onRoleChanged`.
  - `onRoleChanged` cho Kras biết GM / "đang chờ".
- **Test bắt buộc:** UT-M3-01, UT-M3-02, UT-M3-04 `test/unit/cluster/consensus.spec.ts`, `election-timer.spec.ts`;
  CT-01, CT-03 (kịch bản 7.7), CT-05 `test/integration/election.spec.ts`.
- **Xong khi:** 1 000 lần chạy CT-01 với seed khác nhau đều có đúng 1 GM / term.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-05a` ElectionTimer: ngẫu nhiên 1 500–3 000 ms, clock tiêm được | 1 | UT-M3-04 |
| ☑ | `QB-05b` `handleRequestVote`: 3 điều kiện, fsync trước khi trả lời | 2 | UT-M3-01, UT-M3-02 |
| ☑ | `QB-05c` Ứng viên: `onElectionTimeout`, đếm phiếu cùng term, `becomeLeader` | 2 | CT-01 |
| ☑ | `QB-05d` `stepDown`, check-quorum, `onRoleChanged` | 2 | UT-M3-04, CT-03, CT-05 |

## QB-06 · AppendEntries, commit theo term, NoOp — 5/12 ⭐
- **File:** `src/replication/replication.service.ts`
- **FR:** M3-06, M4-01…04
- **Làm:**
  - GM: `nextOffset[p] = lastOffset + 1`, `matchOffset[p] = 0` khi lên GM; append `NoOp{term}` ngay; gửi AppendEntries mỗi 300 ms hoặc ngay khi có entry mới (gom tối đa 50 entry/lần).
  - Bị từ chối → dùng `conflictTerm/conflictOffset` lùi `nextOffset` rồi gửi lại.
  - `advanceCommit()`: quy tắc docs/08 §8.1 (chỉ entry `term == currentTerm`). Commit xong → `applyCommitted()` gọi lần lượt các handler `onCommitted` theo offset tăng dần, **không bao giờ bỏ qua hay lặp offset**.
  - Backup: quy tắc 7 bước docs/08 §8.1.
  - `ready` = NoOp của term mình đã commit. `propose()` khi chưa `ready` → reject `NOT_READY`.
- **Test bắt buộc:** UT-M4-02, UT-M4-03 `test/unit/replication/replication.spec.ts` (UT-M4-03 dựng đúng Hình 8 Raft);
  CT-02, CT-04, CT-06 `test/integration/replication.spec.ts`.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-06a` Khởi tạo GM: `nextOffset/matchOffset`, append NoOp, vòng gửi AppendEntries (gom ≤ 50) | 2 | CT-02 |
| ☑ | `QB-06b` Backup `handleAppendEntries`: quy tắc 7 bước, cắt đuôi xung đột | 2 | UT-M4-02 |
| ☑ | `QB-06c` GM xử lý từ chối: lùi `nextOffset` theo `conflictTerm/Offset` | 1 | UT-M4-02, CT-06 |
| ☑ | `QB-06d` `advanceCommit` (chỉ term hiện tại), `applyCommitted` đúng một lần, `ready` | 2 | UT-M4-03, CT-04 |

## QB-07 · RaftActionLog + Forward + WhoIsGM — 6/12 · ghép với Kras
- **File:** `src/replication/raft-action-log.ts`, `src/replication/forward.handler.ts`
- **FR:** M1-05, M1-08, M4-03, M4-07
- **Làm:**
  - `startCore()` trong [src/bootstrap/core.ts](../src/bootstrap/core.ts) (file của bạn): dựng transport, RPC, consensus, replication,
    trả `Core`. Đây là chỗ duy nhất được `new` lớp hạ tầng (test AT-L-04). `src/main.ts` đã xong, không ai sửa.
  - `RaftActionLog implements ActionLogPort`: `propose()` trên GM → append + chờ commit → resolve `{offset, term}`; trên backup → reject `NOT_LEADER{leaderId}` (việc forward là của Kras ở `CommandForwarder`).
  - `ForwardHandler` (chạy trên GM): nhận `Forward`; nếu `requestId` đang chờ commit → gắn vào cùng promise (không append lần hai); nếu đã commit → gọi `deps.lookupProcessed(requestId)` (kiểu `ProcessedLookup` trong
    [src/shared/ports/hooks.port.ts](../src/shared/ports/hooks.port.ts); Kras cài, bạn test bằng hàm giả) và trả kết quả cũ.
  - `WhoIsGM` trả `{leaderId, term}` từ state hiện tại.
- **Test bắt buộc:** UT-M4-05 `test/unit/replication/raft-action-log.spec.ts`, `forward.handler.spec.ts`.
- **Xong khi:** UT-M4-05 xanh; CT-08 (Kras viết trên harness của bạn) chạy được với `RaftActionLog`.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-07a` RaftActionLog: `propose`, `onCommitted`, `roleInfo`, NotLeaderError | 1.5 | UT-M4-05 |
| ☑ | `QB-07b` ForwardHandler: requestId đang chờ → gắn promise; đã commit → `lookupProcessed` | 1.5 | UT-M4-05 |
| ☑ | `QB-07c` WhoIsGM + `startCore` nối mọi phần (bootstrap/core.ts) | 2 | CT-08 (cùng Kras) |

## QB-08 · Snapshot + khởi động lại — 7/12
- **File:** `src/replication/snapshot-store.ts` (`implements SnapshotPort` trong hooks.port.ts), `src/bootstrap/core.ts`
- **FR:** M4-05, M4-06; NFR-FT-02
- **Làm:** Kras gọi `core.snapshots.save({lastIncludedOffset, lastIncludedTerm, state, stateHash})` khi apply `PhaseStarted` (cuối pha trước). Khởi động: nạp snapshot (kiểm hash; file hỏng thì bỏ, ghi lý do) → core giao lại toàn bộ log đã commit từ offset 1 tới `meta.commitOffset` qua `onCommitted`, `GameNode` bỏ qua offset ≤ `lastIncludedOffset` → vào Backup. Không cắt log.
- **Test bắt buộc:** UT-M4-04 `test/unit/replication/snapshot-store.spec.ts`; CT-11 `test/integration/restart.spec.ts`
  (kịch bản 7.9: node restart = tạo lại object từ cùng thư mục, hash phải bằng các node khác).

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-08a` SnapshotStore: save/load, kiểm hash, bỏ file tmp sót | 1.5 | UT-M4-04 |
| ☑ | `QB-08b` Khởi động lại: nạp snapshot, replay tới `commitOffset`, vào Backup | 1.5 | CT-11 |

## QB-09a · API ClusterHarness — 5/12 tối (sớm, để Kras viết CT-08/09/10 song song)
- **File:** `test/integration/cluster-harness.ts` (bạn sở hữu; Kras chỉ dùng, không sửa)
- **Làm:** chốt chữ ký trước, cài dần sau:
  ```ts
  const h = new ClusterHarness({ n: 5, seed, makeApp });  // makeApp: (nodeId) => App, Kras truyền vào
  await h.start(); await h.waitForLeader();
  h.node(i).actionLog; h.leader(); h.kill(i); await h.restart(i); h.partition([[1,2],[3,4,5]]); h.heal();
  await h.advance(ms);       // thời gian giả
  h.assertInvariants();      // 4 bất biến docs/10 §10.2
  ```
- Bản đầu (5/12) chỉ cần `start/waitForLeader/kill/advance` (Raft chưa hoàn chỉnh cũng được); PR riêng, merge sớm để Kras viết CT-08/09/10.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-09a` Khung `ClusterHarness` (start, waitForLeader, kill, advance) — PR riêng, merge sớm | 2 | harness.spec |

## QB-09b · Kiểm tra bất biến + test cụm — 7–8/12
- **File:** `test/integration/*.spec.ts` của bạn (election, replication, partition, restart)
- **Làm:** `assertInvariants()` chạy sau mỗi tick trong mọi CT của bạn.
- **Test bắt buộc:** CT-01…06, CT-11; harness tự có test `test/integration/harness.spec.ts` (bất biến phải BẮT được
  một log giả cố tình sai — chứng minh helper không luôn xanh).
- **Xong khi:** mỗi CT chạy ≥ 50 seed, toàn bộ `npm test` < 60 s.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-09b-1` `assertInvariants()` 4 bất biến + test nó bắt được log sai | 2 | harness.spec |
| ☑ | `QB-09b-2` Harness: restart, partition, heal, drop | 1.5 | harness.spec |
| ☑ | `QB-09b-3` CT-01…03 nhiều seed | 1.5 | CT-01, 02, 03 |
| ☑ | `QB-09b-4` CT-04…06 nhiều seed | 1.5 | CT-04, 05, 06 |

## QB-10 · Admin watch + gộp log Lamport — 9/12
- **File:** `src/admin/status-table.ts`, `src/admin/log-merger.ts` (logic, có test), `scripts/admin/status.ts` (lệnh `status`, `watch`),
  `scripts/merge-logs.ts` (vỏ mỏng gọi logic). Không sửa `scripts/admin/index.ts`, `faults.ts` (của Kras).
- **FR:** M5-04, M9-03
- **Làm:** `watch` gọi `/status` 5 node mỗi 500 ms, in bảng (node, role, term, leader, commit, hash 8 ký tự), tô màu GM. `merge-logs` đọc `/log` của 5 node, sắp theo `(lamport, nodeId)`, in một dòng thời gian.
- **Không chờ KR-08:** code theo đặc tả `GET /status`, `GET /log` ở docs/08 §8.3 và kiểu `NodeStatus`; test bằng `fetch` giả.
- **Test bắt buộc:** UT-M9-02 `test/unit/admin/log-merger.spec.ts`, `status-table.spec.ts`.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-10a` LogMerger (sắp `(lamport, nodeId)`, node chết → dòng `down`) | 1 | UT-M9-02 |
| ☑ | `QB-10b` StatusTable (bảng, tô màu GM) | 1 | UT-M9-02 |
| ☑ | `QB-10c` `scripts/admin/status.ts` (status, watch) + `scripts/merge-logs.ts` | 1 | — |

## QB-11 · Đo số liệu — 10/12
- Không cần unit test (task đo). Script đo phải in seed và tham số để chạy lại được.
- CH-01 (AV-01), CH-02 (AV-02), CH-03 (CON-03/04), CH-06, CH-07. Ghi `report/measurements.csv`, vẽ biểu đồ p50/p95.

**Chia nhỏ (mỗi dòng một PR, tick khi merge):**

| ☐ | Việc | Giờ | Test (ID) |
|---|---|---|---|
| ☑ | `QB-11a` Script đo CH-01, CH-02 + CSV | 2 | — |
| ☑ | `QB-11b` CH-03, CH-06, CH-07 + biểu đồ p50/p95 | 2 | — |

## QB-12 · Báo cáo + slide — 10–12/12
- Không có code, không cần test.
- Viết các chương được giao trong [report/README.md](../report/README.md). Slide phần 3–6. Diễn tập demo bước 0, 3, 5, 6.

---

### Checklist tự kiểm trước khi bảo vệ
- [ ] Giải thích được vì sao fsync `votedFor` trước khi trả lời.
- [ ] Vẽ lại tay kịch bản Hình 8 Raft và vì sao cần NoOp.
- [ ] Giải thích log matching bằng quy nạp (2 câu).
- [ ] Giải thích CAP/FLP cho cụm này.
- [ ] Trả lời được câu hỏi về NightResolved và requestId (phần của Kras).
