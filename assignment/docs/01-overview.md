# 01. Tổng quan, phạm vi, giả định

## 1.1 Bài toán

Ma Sói cần một người quản trò (Game Master, GM) giữ bí mật vai, nhận hành động đêm, kiểm phiếu ban ngày.
Nếu GM là một server duy nhất thì GM chết là ván chơi mất. WolfNet đặt GM lên một **cụm 5 node**:
mọi hành động là một entry trong log nhân bản; node nào làm GM cũng chỉ là leader hiện tại của log đó.

**Mục tiêu (giữ từ v1):**

1. GM tự phục hồi: GM chết thì cụm tự bầu GM mới trong ≤ 5 s, client không phải làm gì.
2. Ván chơi không mất: hành động đã được báo "thành công" không bao giờ biến mất.
3. Không trùng: bấm lại một lệnh (retry) không tạo ra hai phiếu.
4. Không mâu thuẫn: mọi node có cùng trạng thái tại cùng `commitOffset`; không có hai GM cùng ghi.

## 1.2 Luật game rút gọn (phạm vi demo)

| Mục | Luật |
|---|---|
| Số người chơi | 5–10 |
| Vai | Sói (1–2), Bảo vệ (1), Tiên tri (1), Dân (còn lại) |
| Chia vai | Hàm tất định của `seed` trong `GameStarted{seed}` |
| Đêm | Sói chọn 1 nạn nhân (nhiều Sói chọn khác nhau: lấy entry Sói cuối theo offset); Bảo vệ chọn 1 người (không được bảo vệ cùng người 2 đêm liền); Tiên tri soi 1 người (biết là Sói hay không) |
| Kết quả đêm | Nạn nhân chết trừ khi được Bảo vệ chọn |
| Ngày | Người còn sống bỏ phiếu; chọn lại thì phiếu sau thay phiếu trước |
| Kiểm phiếu | Nhiều phiếu nhất bị treo; hoà hoặc không ai bỏ phiếu → không ai bị treo |
| Thắng | Dân thắng khi hết Sói; Sói thắng khi số Sói ≥ số người còn lại |
| Hết giờ | Mỗi pha có `deadline` (mặc định đêm 30 s, ngày 60 s); hết giờ thì đóng pha với hành động đã có |

## 1.3 Giả định

| ID | Giả định | Hệ quả thiết kế |
|---|---|---|
| A1 | Node lỗi kiểu crash, có thể khởi động lại; đĩa không hỏng | `meta.json` (term, votedFor) và log được fsync trước khi trả lời |
| A2 | Không có node gian lận | Không cần chữ ký, không cần BFT (cần N ≥ 3f+1 nếu có) |
| A3 | Mạng có thể trễ, mất gói, chia cắt, nhưng cuối cùng thông | Timeout ngẫu nhiên tránh chia phiếu |
| A4 | N = 2f + 1; demo N = 5, f = 2 | Chịu được 2 node chết cùng lúc |
| A5 | Danh sách node cố định trong `config/cluster.json` | Không đổi thành viên động |
| A6 | Server node tin cậy, giữ vai bí mật | Client chỉ nhận vai của mình, xác thực bằng token |
| A7 | Luật game là hàm tất định của (log, seed) | Mọi node replay cùng log ra cùng trạng thái; so được `stateHash` |

**Safety không phụ thuộc thời gian.** Timeout chỉ để phát hiện lỗi và giữ tiến độ. Theo FLP, khi mạng
chập chờn kéo dài cụm có thể tạm dừng (mất availability) nhưng không ra kết quả sai. Chọn **CP** trong CAP.

## 1.4 Chín vấn đề và cách giải

| ID | Vấn đề | Ví dụ trong game | Cách giải v2 | Chương |
|---|---|---|---|---|
| P1 | GM là điểm lỗi đơn | GM tắt giữa lúc bỏ phiếu | Replicated log 5 node + tự bầu GM; client nối node cửa ngõ | Ch1, Ch9, Ch10 |
| P2 | Không phân biệt GM chết hay chậm | GM im 3 s | Heartbeat (AppendEntries rỗng, có reply) + election timeout ngẫu nhiên 1,5–3 s; chỉ "nghi ngờ" | Ch2, Ch9 |
| P3 | Ai làm GM mới? | 3 backup cùng thấy GM chết | Bầu theo term, 1 phiếu/term, chỉ bầu cho log đủ mới, cần đa số | Ch8, Ch9 |
| P4 | Hai GM cùng lúc | Chia mạng 3–2, GM cũ lag rồi quay lại | Vote-once; GM thiểu số không commit được; term làm fencing; check-quorum | Ch9 |
| P5 | GM mới không biết trạng thái | Không biết ai chết, Seer soi ai | Entry đã commit nằm trên đa số; luật bầu cử; NoOp; snapshot + replay | Ch4, Ch9, Ch10 |
| P6 | Thứ tự hành động | Sói cắn An, Bảo vệ cứu An gần như cùng lúc | Thứ tự = offset do GM gán; hành động đêm giao hoán; Lamport chỉ để quan sát | Ch4, Ch9 |
| P7 | Mất hoặc trùng message | Bấm vote đúng lúc GM chết, bấm lại | ACK + retry + bảng requestId trong log + clientSeq | Ch2, Ch10 |
| P8 | Kết quả đêm phải nguyên tử | Crash giữa chừng: "An chết" mà chưa ghi "An được cứu" | Barrier bằng entry `PhaseClosed`; kết quả là **một** entry `NightResolved` | Ch6, Ch9, Ch11 |
| P9 | Kết quả treo cổ thống nhất | GM chết lúc kiểm phiếu | Phiếu và `VoteTallied` là entry, commit qua quorum | Ch9 |

> "Đa số người chơi bỏ phiếu" là **luật game**; "đa số node xác nhận" là **consensus**. Hai thứ không liên quan.

## 1.5 Thay đổi so với v1

| Hạng mục | v1 | v2 | Vì sao |
|---|---|---|---|
| Bầu GM | Bully + "liên lạc được đa số" | Bầu theo term, vote-once, cần đa số phiếu | Ch9; v1 có thể ra 2 GM cùng epoch |
| Đồng bộ log | So offset | Log matching (term, offset), cắt đuôi xung đột | Ch9 |
| Kết quả đêm | "2PC GM ↔ backup" | Một entry `NightResolved` commit qua quorum | Ch7: replica cần consensus |
| 2PC | Lõi M6 | Chỉ giữa cụm game và Stats service (Could) | Ch7: atomic commit giữa bên độc lập |
| Thứ tự | (lamport, nodeId) | Offset trong log; Lamport cho log quan sát | Ch4: C(A) < C(B) không suy ra A → B |
| Chống trùng | requestId | requestId + clientSeq | Ch10 |
| Barrier hết giờ | Timer cục bộ | Entry `PhaseClosed{reason: timeout}` | Ch11 + SMR tất định |
| Client | Tự tìm GM | Nối cố định 1 node cửa ngõ | Ch1: failure + location transparency |
| Công nghệ | Java / TS mâu thuẫn | TypeScript/NestJS, lõi tự viết | Lõi là chủ đề đồ án |

## 1.6 Ngoài phạm vi

MapReduce, edge cache, Berkeley/Cristian, web UI, InstallSnapshot / log compaction, thay đổi thành viên cụm,
Byzantine. 2PC với Stats service và vector clock chỉ làm nếu xong sớm.
