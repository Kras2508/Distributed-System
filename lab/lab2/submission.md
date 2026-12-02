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
| `lab/venv` đã tạo trên từng máy (`bash setup_venv.sh`) | Mạng lớp có thể chậm, đừng để đến lúc đó mới cài |
| N máy Linux (hoặc VM) đủ pin | Worker Lab 1 là VM trên máy bạn cùng nhóm |
| Mạng mà các máy thấy được nhau | **Điểm rủi ro lớn nhất**, xem mục 5 |
| Video quay dự phòng | Không bắt buộc, nhưng có ích nếu mạng ở lớp hỏng |
| Slide | Chỉ làm nếu thầy yêu cầu |

Không cần báo cáo, nên **đừng tốn thời gian viết báo cáo** như Lab 1.

## 4. Kịch bản demo (khoảng 5 phút)

Chuẩn bị: 🟣 1 terminal server, 🟣🟠 mỗi máy 1 terminal agent. Mọi terminal: `cd ~/Project/DS/lab/lab2 && source ../venv/bin/activate`.

| Bước | Làm / gõ | Điểm cần nói |
|---|---|---|
| 1 | Mở `monitor.proto` | `Metric(time, hostname, metric, value)` đúng PDF. `CommandStream` đúng prototype, vì sao chiều "ngược" (`instruction.md` 4.2) |
| 2 | 🟣 `python server.py --raw` | `--raw` in từng bản ghi dạng `(time, hostname, metric, value)` |
| 3 | 🟣🟠 `python client.py --server <IP_FEDORA>:50051` | Server báo `[+] agent ... connected`, metric của 2 hostname xen kẽ, đều đặn |
| 4 | 🟠 `yes > /dev/null` (Ctrl+C sau vài giây) | `cpu` của máy đó tăng, chứng tỏ số liệu thật |
| 5 | Server: `list`, rồi `<host_bạn> uptime` | Chỉ máy đó chạy, kết quả về server ngay, không chờ chu kỳ |
| 6 | `* hostname` | Gửi tới mọi agent |
| 7 | `<host> sleep 20; echo xong`, rồi ngay sau đó `<host> date` | `date` trả về ngay, metric vẫn chạy. Mỗi lệnh chạy ở thread riêng |
| 8 | `<host> ls /khongco` | `exit=2`, agent không crash |
| 9 | Ctrl+C agent 🟠 | Server báo `disconnected`, agent kia vẫn chạy |
| 10 | Mỗi thành viên nói phần mình làm | |

## 5. Rủi ro khi demo tại lớp

- **Mạng:** cả nhóm dùng hotspot 5G của điện thoại. IP server truyền bằng `--server`, nên đổi mạng chỉ cần đổi tham số.
- **Cổng 50051:** firewall Fedora phải tắt (`sudo systemctl stop firewalld`). Thử `nc -zv <IP_FEDORA> 50051` từ máy bạn.
- **Server cũ còn chạy:** server báo `Không mở được cổng 50051`. Tắt tiến trình cũ: `ss -ltnp | grep 50051`.
- **Hai máy trùng hostname** (ví dụ cùng `ubuntu`): dùng `--hostname`.
- **Lỡ khởi động lại máy:** `source ../venv/bin/activate` lại.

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
- [ ] Danh sách kiểm tra ở `instruction.md` mục 5 đã đạt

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
