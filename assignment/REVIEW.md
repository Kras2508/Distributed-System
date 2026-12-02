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
