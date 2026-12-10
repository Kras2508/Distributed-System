# 11. Kịch bản demo (≈ 12 phút)

Chuẩn bị: 1 màn hình chia 4 ô — (1) `npm run admin -- watch` (bảng role/term/commit 5 node, refresh 500 ms),
(2)(3)(4) ba client CLI nối node 1, 2, 3. Các client còn lại chạy bot (`npm run bots -- 3`).
Deadline pha: đêm 30 s, ngày 60 s (`config/cluster.json`; barrier thường đóng pha sớm hơn).

| # | Thời lượng | Hành động | Người nói | Điểm cần chỉ |
|---|---|---|---|---|
| 0 | 1' | Giới thiệu kiến trúc (hình 3.2) | Qbao | 5 node giống nhau, client nối node cửa ngõ |
| 1 | 2' | `docker compose up`; 6 người join, start | Kras | Ô admin: 1 GM, term 1; mỗi client chỉ thấy vai mình |
| 2 | 2' | Ván thường: đêm 1 → ngày 1 | Kras | Sự kiện có offset; Tiên tri nhận kết quả riêng |
| 3 | 2' | **Kill GM lúc đang vote** (`admin kill gm`: CLI tự tìm GM); client bấm vote ngay | Qbao | Term 2, GM mới < 5 s; client không reconnect; phiếu không mất, không trùng |
| 4 | 2' | **Kill GM sau PhaseClosed** (`admin kill-after gm PhaseClosed`) | Kras | Kết quả đêm đúng một lần; hash 5 node bằng nhau |
| 5 | 2' | **Chia mạng 2–3** chứa GM ở phía 2; client phía 2 thấy "đang chờ"; heal | Qbao | Phía thiểu số không commit; entry lạc bị cắt (log trước/sau) |
| 6 | 1' | **Restart node** đã kill ở bước 3 | Qbao | Nạp snapshot + replay, bắt kịp, hash khớp |
| 7 | 0,5' | Gộp log theo Lamport (`npm run merge-logs`) | Kras | Một dòng thời gian nhất quán nhân quả |

**Phương án dự phòng:** quay sẵn video từng bước (OBS) ngày 11/12; nếu Docker lỗi, chạy 5 node bằng
`npm run cluster:local` (5 tiến trình, cổng khác nhau).

**Câu hỏi bảo vệ dự kiến:** xem bảng mục 14 trong thiết kế v2 và [12-design-decisions.md](12-design-decisions.md).
Mỗi người phải trả lời được câu hỏi về phần của người kia ở mức "cơ chế gì, vì sao, chương nào".
