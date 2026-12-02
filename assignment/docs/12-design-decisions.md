# 12. Quyết định thiết kế bổ sung (ADR)

Các điểm dưới đây thiết kế v2 chưa nói rõ hoặc tự mâu thuẫn. Đã chốt để code không lệch nhau.
Đã đưa vào bản v2 (mục 15 và các đoạn thay thế tương ứng); cột cuối ghi chỗ đã sửa.

| ID | Vấn đề trong v2 | Quyết định | Sửa trong báo cáo |
|---|---|---|---|
| ADR-01 | Bảng mục 1 gọi entry là `PhaseTimeout`, mục 7 gọi `PhaseClosed{reason: timeout}` | Chỉ dùng `PhaseClosed{phase, round, reason: all\|timeout}` cho cả đêm và ngày | Bảng mục 1, dòng "Barrier hết giờ" |
| ADR-02 | Mục 6.2 bước 1: GM kiểm luật **trước** append. Nhưng GM có thể kiểm trên state chưa gồm entry đang chờ commit (vd 2 vote liên tiếp, PhaseClosed đang chờ) | Kiểm luật là một phần của `apply` (tất định, chạy theo offset trên mọi node). `apply` trả `Rejected(reason)` và vẫn ghi `processed[requestId]`. Kiểm ở GM trước append chỉ để trả lỗi sớm | Mục 6.2 bước 1 và FR-M7-04 |
| ADR-03 | Mục 7.2 bước 6: GM mới "thấy PhaseClosed chưa có NightResolved thì tính lại". Nếu kiểm **trước** khi NoOp commit, GM mới có thể propose NightResolved thứ hai trong khi bản term cũ đang chờ commit | PhaseController chỉ chạy kiểm tra phục hồi **sau khi NoOp commit** (lúc đó mọi entry term cũ còn trong log GM đã commit). Thêm phòng thủ: `apply` bỏ qua `NightResolved`/`VoteTallied` thứ hai cùng round | Mục 7.2 bước 6 |
| ADR-04 | `deadline` là "ms tính từ lúc entry commit", nhưng mỗi node thấy commit ở thời điểm khác, và GM mới không biết GM cũ đã đếm bao lâu | Deadline chỉ là timer **cục bộ của GM hiện tại**; không node nào khác dùng nó cho state. GM mới khởi động lại timer đủ `deadlineMs` từ khi NoOp commit (người chơi có thể được thêm thời gian, không bao giờ bị mất thời gian). Client hiển thị đồng hồ chỉ mang tính tham khảo | Mục 7.2 bước 1 |
| ADR-05 | requestId của Forward khi GM đang bầu cử | Node cửa ngõ giữ lệnh trong hàng đợi, thử lại mỗi 200 ms tối đa 5 s, rồi trả `TIMEOUT`; client retry cùng requestId nên an toàn | FR-M1-08 |
| ADR-06 | Token được sinh ở đâu | Node cửa ngõ sinh token bằng `crypto.randomBytes(16)`, chỉ đưa `sha256(token)` vào `PlayerJoined`. Mọi node kiểm token bằng hash trong state đã apply | Mục 9.3 |
| ADR-07 | playerId phải tất định | playerId do node cửa ngõ sinh (`p-${nodeId}-${uuid}`) và nằm trong payload → mọi node có cùng giá trị khi replay | — |
| ADR-08 | `seed` sinh ở đâu | GM sinh bằng `crypto.randomInt` **trước** append và ghi vào payload; `apply` chỉ đọc seed (không gọi random) | — |
| ADR-09 | commitOffset lưu trong meta.json (Raft gốc không lưu) | Giữ: chỉ để biết replay tới đâu khi khởi động; nếu meta cũ hơn thực tế thì GM sẽ gửi commitOffset mới qua AppendEntries. Không bao giờ apply quá commitOffset đã lưu khi chưa có GM | — |
| ADR-10 | Admin message có bị tiêm lỗi? | Admin đi HTTP riêng cổng 500x, không qua FaultInjector, để luôn điều khiển được node bị partition | Mục 9.1 |
| ADR-11 | Sự kiện `VoteCast` có công khai ai bỏ cho ai? | Có (giống luật Ma Sói thường). Hành động đêm thì không công khai | — |
| ADR-12 | Sói có biết đồng đội chọn ai? | Có, qua topic `wolves` (sự kiện `WolfAction`) để thống nhất; entry Sói cuối theo offset quyết định | — |

## Câu hỏi bảo vệ bổ sung

| Câu hỏi | Trả lời ngắn |
|---|---|
| Sao GM không commit entry term cũ bằng đếm bản sao? | Hình 8 bài Raft: entry term cũ có thể nằm trên đa số rồi vẫn bị ghi đè bởi GM khác có log term cao hơn. Chỉ commit entry term hiện tại; entry cũ được commit gián tiếp (NoOp) |
| Sao cần NoOp? | GM mới không biết entry nào của term cũ đã commit. Commit NoOp của term mình thì mọi entry trước nó commit theo log matching; sau đó bảng requestId và trạng thái pha đã đầy đủ |
| Node cửa ngõ chết thì sao? | Client đổi node, Resume bằng lastOffset, gửi lại request chưa ACK cùng requestId → không mất, không trùng |
| Vì sao fsync votedFor? | Node bầu cho A, crash, khởi động lại quên mất, bầu cho B cùng term → hai GM. fsync trước khi trả lời chặn được |
| Read-your-writes đảm bảo thế nào? | ACK mang offset; node cửa ngõ chỉ báo thành công khi `lastApplied ≥ offset` của chính nó |
