# Checklist review PR (Claude và người review đều dùng)

Mức **Must-fix** chặn merge. Mức **Gợi ý** không chặn.

## Must-fix: an toàn của consensus (src/transport, src/cluster, src/replication)
1. **Vote once per term:** `votedFor` và `currentTerm` được fsync **trước** khi trả lời RequestVote; không bao giờ cấp phiếu cho 2 candidate khác nhau trong cùng term; `currentTerm` không giảm.
2. **Log đủ mới:** chỉ cấp phiếu khi `(lastLogTerm, lastLogOffset)` của candidate ≥ của mình (so term trước, offset sau).
3. **Quy tắc term:** message có term nhỏ hơn bị từ chối và trả term hiện tại; term lớn hơn → cập nhật term, xoá votedFor, fsync, về Backup.
4. **Log matching:** AppendEntries kiểm `(prevTerm, prevOffset)`; xung đột (cùng offset khác term) thì cắt từ đó trở đi; không bao giờ cắt entry đã commit.
5. **Commit:** chỉ đếm bản sao cho entry `term == currentTerm`; GM commit NoOp của term mình trước khi phục vụ client (`ready`).
6. **Apply:** `onCommitted` gọi đúng một lần mỗi offset, tăng dần liên tục, không vượt `commitOffset`.
7. **Bền:** log được fsync trước AppendAck/ACK; meta/snapshot ghi file tạm → fsync → rename.
8. **Check-quorum:** GM không nghe đa số trong 1 election timeout thì tự hạ cấp.

## Must-fix: tất định và luật game (src/game)
9. `apply` thuần: không `Date.now()`, `Math.random()`, `process.env`, I/O, không mutate state đầu vào, không phụ thuộc thứ tự duyệt Map chưa sắp.
10. Dedup trong `apply`: `requestId` đã có → trả kết quả cũ; `clientSeq` ≤ seq đã commit → `Rejected(STALE)`; entry Rejected vẫn ghi vào `processed`.
11. Kiểm luật nằm trong `apply` (đúng pha, pha chưa đóng, còn sống, đúng vai, target hợp lệ) — ADR-02.
12. `NightResolved`/`VoteTallied` thứ hai cùng round bị bỏ qua; kết quả chỉ tính từ entry trước `PhaseClosed`.
13. PhaseController chỉ chạy trên GM đã `ready`; phục hồi pha chỉ sau khi NoOp commit (ADR-03); deadline là timer cục bộ (ADR-04).

## Must-fix: client, bảo mật (src/gateway, src/admin)
14. Không gửi vai của người còn sống lên topic `game`; topic `player:<id>`/`wolves` và mọi action yêu cầu token đúng.
15. Log chỉ chứa `sha256(token)`, không chứa token gốc.
16. Node cửa ngõ chỉ báo thành công khi `lastApplied ≥ offset` của ACK; retry giữ nguyên `requestId`.

## Must-fix: hợp đồng và kiến trúc
17. `src/game/**` không import `transport/`, `cluster/`, `replication/` (trừ `action-log.port.ts`).
18. Sửa file hợp đồng (`action-log.port.ts`, `envelope.ts`, `status.ts`, `entries.ts`, `fault-injector.ts`) phải nằm trong PR riêng và mô tả lý do.
19. Có unit test cho logic mới; tên test bắt đầu bằng ID trong docs/10 khi có. Code không có test cho thuật toán lõi = Must-fix.
20. TypeScript strict: không `any` trong file hợp đồng; không `// @ts-ignore` không giải thích.

## Gợi ý (không chặn)
- Đặt tên, tách hàm, log thiếu `nodeId/term/lamport`, comment thừa, hiệu năng không ảnh hưởng demo.
- Docs (`docs/`, `report/`) chưa cập nhật theo thay đổi thiết kế.

## Comment review (một comment duy nhất ở cuối PR)

Không comment inline. Mọi lỗi nằm trong một comment, đủ chi tiết để người nhận **hiểu vì sao sai** rồi
**tự tìm cách sửa**. **Không viết cách sửa, không viết code sửa, không viết sẵn test** (tiết kiệm quota,
và để người làm tự học). Mức độ: `🔴 Must-fix` (chặn merge), `🟡 Gợi ý` (không chặn).

````markdown
❌ Cần sửa        ← hoặc: ✅ OK — sẵn sàng merge

🤖 Reviewer: **Claude Haiku** · 37 dòng thay đổi

@tác-giả PR này làm <task, tóm tắt 1–2 câu>.

| # | Mức | File:dòng | Lỗi | Hậu quả nếu không sửa |
|---|---|---|---|---|
| 1 | 🔴 | assignment/src/cluster/consensus.ts:88 | votedFor chưa fsync | 2 GM cùng term |
| 2 | 🟡 | ... | ... | ... |

**CI:** xanh / đỏ (nếu đỏ: lỗi nào gây ra).

---

### 1. 🔴 votedFor chưa fsync trước khi trả lời — `assignment/src/cluster/consensus.ts:88`
*(checklist #1, FR-M3-02, Ch9)*

**Vấn đề:** `handleRequestVote` gán `this.votedFor = c` rồi trả `granted: true` ngay; `meta.save()` không được `await`.

**Kịch bản gây sai:** term 5, node 3 bầu cho node 1 → trả lời → crash trước khi ghi đĩa → khởi động lại với
`votedFor = null` → node 2 xin phiếu term 5 → node 3 bầu tiếp → node 1 và node 2 cùng có 3/5 phiếu → **hai GM**.

**Vì sao sai:** an toàn của bầu cử dựa vào "mỗi node một phiếu mỗi term"; phiếu chỉ còn giá trị qua crash
nếu đã nằm trên đĩa (giả định A1).

### 2. 🟡 ...

---

**Đã kiểm:** checklist #1–8, 17–20 (các mục khác không liên quan PR này).

_Reviewed by Claude Haiku — model chọn tự động theo file thay đổi (assignment/REVIEW.md)._
````

Lỗi 🔴 viết đủ 3 mục: **Vấn đề** (ở đâu, code đang làm gì), **Kịch bản gây sai** (trạng thái/đầu vào cụ thể
→ kết quả sai), **Vì sao sai** (mục checklist, FR, ADR, chương). Gợi ý 🟡 chỉ 1–2 dòng.
Thiếu test thì ghi "thiếu test cho trường hợp X" như một lỗi, không viết test hộ.

## Chọn model reviewer (tiết kiệm quota)

Workflow tự chọn theo file thay đổi, có thể ghi đè bằng label trên PR:

| PR đụng tới | Model | Giới hạn lượt | Lý do |
|---|---|---|---|
| `src/transport`, `src/cluster`, `src/replication`, `src/shared` | Opus | 40 | Lỗi ở đây là split-brain, mất dữ liệu; cần suy luận kỹ |
| `src/` khác (game, gateway, admin, clock, stats) và **> 80 dòng** đổi | Sonnet | 25 | Thay đổi lớn, nhiều tương tác |
| `src/` khác **≤ 80 dòng**, hoặc chỉ `test/`, `scripts/`, cấu hình, `docs/`, `report/`, `tasks/` | Haiku | 15 | Rẻ nhất; đủ để bắt lỗi theo checklist trên thay đổi nhỏ |
| Label `review:opus` / `review:sonnet` / `review:haiku` | theo label | | Ép model khi cần |
| Label `review:skip` | không chạy | | PR vặt (sửa chữ, đổi tên) |

Mẹo tiết kiệm: mở PR ở chế độ **Draft** khi còn đang làm (Draft không bị review), chỉ bấm
"Ready for review" khi xong; gom nhiều commit nhỏ rồi push một lần, vì mỗi lần push là một lượt review.

## Chương lý thuyết để trích dẫn (theo slide môn học)

| Chủ đề | Chương |
|---|---|
| Kiến trúc, trong suốt (transparency) | Ch1 |
| RPC, marshalling, stub/skeleton, at-least-once | Ch2 |
| Đồng hồ logic Lamport/vector, checkpoint + message logging | Ch4 |
| ACID, giao dịch | Ch6 |
| 2PC, sharding vs replication, Paxos Commit | Ch7 |
| Bầu leader (Bully, ring) | Ch8 |
| Consensus, Raft, FLP, CAP, total order broadcast, state machine replication | Ch9 |
| Fault tolerance, exactly-once = retry + dedup, read-your-writes | Ch10 |
| Barrier, đồng bộ hoá | Ch11 |
