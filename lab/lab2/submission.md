# LAB 2 – YÊU CẦU NỘP BÀI VÀ DEMO

Cách làm chi tiết xem ở `instruction.md`.

## 1. PDF yêu cầu gì

Theo mục "Submission" trang 5 của PDF:

| Hạng mục | Yêu cầu |
|---|---|
| Nộp cá nhân | **Không cần** |
| Báo cáo viết | **Không cần** |
| Hình thức làm | Theo nhóm (PDF "khuyến khích" làm chung) |
| Sản phẩm đánh giá | **Thuyết trình và demo trực tiếp** tất cả phần việc của nhóm |
| Thời điểm | **Buổi học cuối** (final class session) |
| Tính chất | Hoàn toàn là demo kỹ thuật (engineering demonstration) |

> **Khác với Lab 1:** Lab 1 nộp báo cáo và video, không cần demo trực tiếp. Lab 2 thì ngược lại: **không báo cáo, phải demo trực tiếp.** Vì vậy, chương trình phải chạy được ngay tại lớp.

### PDF chưa nói rõ, nên hỏi thầy

- [ ] Ngày giờ cụ thể của buổi cuối và thời lượng demo mỗi nhóm
- [ ] Có cần nộp source code không, và nộp ở đâu
- [ ] Có cần slide không (PDF ghi "present" nhưng cũng nói "purely an engineering demonstration")
- [ ] Mọi thành viên có phải có mặt và tự trình bày phần của mình không
- [ ] Mỗi client có bắt buộc chạy trên một máy riêng không
- [ ] Máy không cài được `grpcio==1.48.2` (Python 3.12 trở lên) có được dùng bản mới hơn không
- [ ] Lab 2 có được demo chung buổi với phần nào của Lab 1 không

## 2. Những gì phải demo được

Đây là các yêu cầu của mục 3 trong PDF:

| # | Yêu cầu | Cách cho thầy thấy |
|---|---|---|
| 1 | Nhiều client, số lượng bằng số thành viên nhóm | Mở terminal của từng client, server hiện đủ hostname |
| 2 | Client gửi dữ liệu giám sát **định kỳ** | Log server chạy đều, có timestamp |
| 3 | Dữ liệu có cấu trúc `(time, hostname, metric, value)` | Log server, và `Metric` trong file `.proto` |
| 4 | Server thu thập dữ liệu từ các client | Log server có dữ liệu xen kẽ của nhiều hostname |
| 5 | Server gửi lệnh điều khiển, client thực thi | Gõ lệnh ở server, client chạy và kết quả quay về |
| 6 | Lệnh dùng **gRPC bidirectional streaming** | Mở dòng `rpc CommandStream (stream ...) returns (stream ...)` trong `.proto` |

## 3. Cần chuẩn bị mang theo

| Thứ cần có | Ghi chú |
|---|---|
| Source code: `.proto`, `server.py`, `client.py`, code thu thập metric | Bắt buộc để chạy demo |
| Code `_pb2` đã sinh trên từng máy, venv đã cài xong | Mạng lớp có thể chậm, đừng để đến lúc đó mới cài |
| N máy Linux (hoặc VM) đủ pin | Worker Lab 1 là VM trên máy bạn cùng nhóm |
| Mạng mà các máy thấy được nhau | **Điểm rủi ro lớn nhất**, xem mục 5 |
| Video quay dự phòng | Không bắt buộc, nhưng có ích nếu mạng ở lớp hỏng |
| Slide | Chỉ làm nếu thầy yêu cầu |

Không cần báo cáo, nên **đừng tốn thời gian viết báo cáo** như Lab 1.

## 4. Kịch bản demo gợi ý

PDF không quy định kịch bản. Đây là gợi ý, khoảng 5–7 phút:

| Bước | Làm gì | Điểm cần nói |
|---|---|---|
| 1 | Sơ đồ kiến trúc và `hostname`, IP từng máy | Có N client và 1 server trên các máy khác nhau |
| 2 | Mở file `.proto` | Cấu trúc 4 trường, và vì sao `CommandStream` có chiều "ngược" |
| 3 | Khởi động server, rồi lần lượt từng client | Server báo từng client kết nối |
| 4 | Xem log metric chạy | Định kỳ, có đủ 6 metric của nhiều hostname |
| 5 | Tạo tải trên một client, ví dụ tải file lớn | Giá trị `net_in` hoặc `cpu` tăng, chứng tỏ số liệu là thật |
| 6 | Server gửi lệnh tới **một** client, ví dụ `uptime` | Client chạy ngay và kết quả về server, các client khác không bị ảnh hưởng |
| 7 | Gửi lệnh trong lúc metric đang chạy | Lệnh đến ngay, không chờ chu kỳ, và metric không bị gián đoạn |
| 8 | Gửi một lệnh sai | Client trả lỗi, không crash |
| 9 | Tắt một client (`Ctrl+C`) | Server phát hiện, các client còn lại vẫn chạy |
| 10 | Mỗi thành viên nói phần mình làm | PDF yêu cầu trình bày "all aspects" |

## 5. Rủi ro khi demo tại lớp

Lab 1 đã có sự cố do IP đổi, và Lab 2 cũng phụ thuộc mạng như vậy.

- **IP đổi hoặc Wi-Fi lớp chặn các máy thấy nhau:** chuẩn bị sẵn hotspot điện thoại. **Truyền IP server bằng tham số**, đừng ghi cứng trong code, để đổi mạng chỉ cần sửa tham số.
- **VM không ra được mạng ngoài máy chủ của nó:** kiểm tra chế độ **Bridged** như Lab 1. Riêng hotspot và một số Wi-Fi có thể không hỗ trợ bridged tốt, nên hãy thử trước trên chính mạng đó.
- **Cổng 50051 bị chặn:** kiểm tra firewall trên máy server. Thử bằng `nc -zv <IP_SERVER> 50051` từ từng client.
- **Tên card mạng thay đổi:** Wi-Fi và LAN có tên khác nhau, kiểm tra lại bằng `ip -br link`.
- **Lỡ khởi động lại máy:** phải `source venv/bin/activate` lại trước khi chạy.

## 6. Câu hỏi có thể gặp

Thầy có thể hỏi những câu sau (đây là dự đoán, không phải từ PDF). Nhóm nên trả lời được:

1. Vì sao gửi lệnh dùng bidirectional streaming mà không để client hỏi định kỳ (polling)?
2. Vì sao client mở stream trong khi server mới là bên ra lệnh?
3. Vì sao `CommandResponse` là đầu vào và `CommandRequest` là đầu ra của `CommandStream`?
4. Các file `_pb2.py` và `_pb2_grpc.py` chứa gì? Số tag như `= 1` dùng để làm gì?
5. Server quản lý nhiều client cùng lúc thế nào? `max_workers` ảnh hưởng ra sao?
6. Điều gì xảy ra khi client mất kết nối giữa chừng?
7. Vì sao `iostat` chạy với `1 2` và bỏ báo cáo đầu tiên?
8. `/proc` và `/sys` là gì? "Everything is a file" nghĩa là sao?
9. Chạy lệnh shell từ xa qua `insecure_channel` có rủi ro gì, và khắc phục thế nào?

## 7. Checklist trước buổi demo

**Một tuần trước**
- [ ] Đã hỏi thầy các mục ở phần 1
- [ ] Tất cả yêu cầu ở phần 2 đã chạy được
- [ ] Danh sách kiểm tra ở `instruction.md` mục 9 đã đạt

**Một ngày trước**
- [ ] Đã diễn tập đủ kịch bản trên **tất cả** các máy, tính cả thời gian
- [ ] Đã thử chạy trên hotspot dự phòng
- [ ] Đã phân công ai nói phần nào
- [ ] Đã quay video dự phòng (nếu làm)

**Ngay trước khi demo**
- [ ] Các máy đã sạc đầy pin, VM đã bật
- [ ] `hostname -I` trên từng máy, cập nhật IP server
- [ ] `nc -zv <IP_SERVER> 50051` thành công từ mọi client
- [ ] Đã activate venv, chữ trong terminal đủ lớn để thầy đọc
