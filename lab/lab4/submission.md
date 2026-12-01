# LAB 4 – YÊU CẦU NỘP BÀI VÀ DEMO

Cách làm chi tiết xem ở `instruction.md`.

## 1. PDF yêu cầu gì

Theo mục "Submission" trang 3 của PDF:

| Hạng mục | Yêu cầu |
|---|---|
| Hình thức làm | Được làm theo nhóm |
| Demo | **Bắt buộc**, mỗi nhóm demo ứng dụng của mình |
| Chấm điểm | Theo **chức năng** và **độ hoàn thiện** của các tính năng đã làm |
| File nộp | **Một** file nén mỗi nhóm, chứa **mọi file cấu hình và source code** |
| Tên file | **`<StudentID1>_<StudentID2>.zip`** |
| Báo cáo viết | PDF không nhắc tới, nên hiểu là **không cần** |

> **Khác với Lab 2 và Lab 3:** Lab 4 **phải nộp file zip** và **được chấm điểm theo tính năng**. Càng nhiều tính năng chạy được (đặc biệt là các plugin) thì điểm càng cao.

### PDF chưa nói rõ, nên hỏi thầy

- [ ] Hạn nộp file zip, và nộp ở đâu (LMS, email, ...)
- [ ] Demo vào buổi nào, thời lượng mỗi nhóm
- [ ] Nhóm 3 người trở lên thì đặt tên file thế nào (`<ID1>_<ID2>_<ID3>.zip`?)
- [ ] Có cần `README` hoặc hướng dẫn chạy trong file zip không
- [ ] Tối thiểu bao nhiêu plugin, hay chỉ cần plugin lọc trùng
- [ ] Lab 2, 3, 4 có demo gộp một lần không (Lab 4 đã bao gồm Lab 2 và phần lớn Lab 3)

## 2. Những gì phải demo được

Đây là các yêu cầu của mục 2 trong PDF:

| # | Yêu cầu | Cách cho thầy thấy |
|---|---|---|
| 1 | Agent thu thập dữ liệu localhost, gửi lên server qua gRPC | Log agent, và dữ liệu xuất hiện ở analysis app |
| 2 | Agent nghe lệnh từ server qua gRPC | Lệnh từ analysis app được agent thực thi |
| 3 | Agent đọc và cập nhật cấu hình real-time từ etcd | `etcdctl put` đổi `interval`, agent đổi chu kỳ ngay |
| 4 | Cấu hình đúng định dạng Listing 2 (có `plugins`) | Mở file JSON cấu hình đang dùng |
| 5 | Plugin, ví dụ lọc dữ liệu trùng | `put` config thêm `DedupPlugin`, số bản ghi gửi đi giảm |
| 6 | gRPC server chuyển dữ liệu vào Kafka | `kafka-console-consumer` trên topic dữ liệu |
| 7 | gRPC server chuyển lệnh từ Kafka xuống agent | Lệnh đi analysis app → Kafka → server → agent |
| 8 | Analysis app đọc Kafka và in stdout | Terminal của analysis app |
| 9 | Analysis app gửi lệnh vào Kafka (lệnh giả là đủ) | Gõ lệnh ở analysis app |
| 10 | Kafka và etcd chạy trên Kubernetes | `kubectl get pods -n kafka` và `-n etcd` |

## 3. Cần chuẩn bị

### 3.1 File nộp

| Thứ cần có | Ghi chú |
|---|---|
| Source code: agent, plugin, gRPC server, analysis app | |
| File `.proto` (và có thể cả `_pb2.py` đã sinh) | Kèm lệnh sinh code trong README |
| Manifest Kubernetes: `kafka.yaml`, `etcd.yaml` (+ NodePort nếu có) | PDF ghi "all configuration files" |
| File JSON cấu hình mẫu | Đúng Listing 2 |
| `requirements.txt` | Có các bản ghim (xem `instruction.md` mục 3.4) |
| `README.md` ngắn | Không bắt buộc nhưng nên có: thứ tự chạy và lệnh chạy |
| **Không** có `venv/`, `__pycache__/`, file PDF đề | |

Lệnh đóng gói xem `instruction.md` mục 11. Sau khi nén, **giải nén ra thư mục khác và chạy thử** để chắc không thiếu file.

### 3.2 Mang theo khi demo

| Thứ cần có | Ghi chú |
|---|---|
| Cluster chạy được, Kafka + etcd Running | **Điểm rủi ro lớn nhất**, xem mục 5 |
| n máy chạy agent, venv đã cài xong | Mỗi máy có đủ thư mục `plugin/` |
| Vài file config JSON soạn sẵn | Không plugin, có `DedupPlugin`, nhiều plugin, tên plugin sai |
| Một plugin mới **chưa nạp**, để thêm lúc demo | Cho thấy thêm tính năng mà không dừng hệ thống |
| Video quay dự phòng | Không bắt buộc, nhưng có ích nếu cluster hỏng tại lớp |

## 4. Kịch bản demo gợi ý

PDF không quy định kịch bản. Đây là gợi ý, khoảng 8–10 phút. Vì chấm theo tính năng, hãy **cho thấy từng tính năng một cách rõ ràng**:

| Bước | Làm gì | Điểm cần nói |
|---|---|---|
| 1 | Sơ đồ kiến trúc (Figure 1 PDF), chỉ từng thành phần chạy trên máy nào | Lab 1 (K8s, Kafka) + Lab 2 (gRPC) + Lab 3 (etcd) + plugin |
| 2 | `kubectl get pods -n kafka`, `-n etcd` | Hạ tầng trên Kubernetes |
| 3 | Bật gRPC server, analysis app, rồi từng agent | Analysis app in dữ liệu của mọi agent |
| 4 | `kafka-console-consumer` trên topic dữ liệu | Dữ liệu thực sự đi qua Kafka, server chỉ là broker |
| 5 | Analysis app gửi lệnh tới **một** agent | Lệnh đi qua Kafka rồi gRPC stream, agent chạy, kết quả quay về |
| 6 | `put` config đổi `interval` và bớt `metrics` | Real-time qua etcd watch, không restart |
| 7 | `put` config thêm `plugin.dedup.DedupPlugin` | Agent in `initialized`, số bản ghi gửi đi giảm (`disk read`/`net in` = 0 bị lọc) |
| 8 | Thêm file plugin mới vào `plugin/` rồi `put` config có plugin đó | **Thêm tính năng không downtime**, đúng mục tiêu của plugin architecture |
| 9 | Bỏ plugin khỏi config | Agent gọi `finalize()`, in thống kê |
| 10 | `put` config có tên plugin sai | Agent cảnh báo, vẫn chạy |
| 11 | Tắt một agent | Các phần còn lại vẫn chạy |
| 12 | Mỗi thành viên nói phần mình làm | |

## 5. Rủi ro khi demo tại lớp

Lab 4 phụ thuộc **nhiều thành phần nhất**, nên nhiều chỗ có thể hỏng nhất.

- **IP đổi làm hỏng cluster:** đã xảy ra (ngày 2026-12-01 IP master đổi từ `10.44.39.188` sang `192.168.110.187`, cluster không truy cập được). Dùng hotspot cố định, tập dựng lại cluster + Kafka + etcd thật nhanh, và có danh sách lệnh sẵn. Xem thêm `../lab3/submission.md` mục 5.
- **IP pod Kafka và etcd đổi** sau khi cluster hoặc pod khởi động lại: sửa `/etc/hosts` trên master (và máy agent nếu dùng IP pod của etcd).
- **Kafka khởi động chậm:** các pod Kafka cần thời gian để bầu controller. Bật cluster sớm, kiểm tra topic trước khi bắt đầu.
- **Lệnh cũ bị chạy lại** khi khởi động lại server (xem `instruction.md` mục 7.3). Tập lại cả bước khởi động lại.
- **Thiếu file plugin trên một máy agent:** chép đủ thư mục `plugin/` lên mọi máy trước buổi demo.
- **Các rủi ro của Lab 2** (cổng 50051, tên card mạng, venv) vẫn còn.

## 6. Câu hỏi có thể gặp

Thầy có thể hỏi những câu sau (đây là dự đoán, không phải từ PDF). Nhóm nên trả lời được:

1. Plugin architecture giải quyết vấn đề gì? Vì sao cần lớp trừu tượng `BasePlugin`?
2. `importlib.import_module` nạp plugin thế nào? Sửa file plugin khi agent đang chạy thì có tác dụng không? Vì sao?
3. Thay đổi danh sách plugin khi đang chạy thì xử lý đồng bộ thế nào?
4. Plugin lọc trùng so sánh số thực thế nào? Nếu lọc hết dữ liệu, làm sao biết agent còn sống?
5. Vì sao đặt Kafka giữa gRPC server và analysis app, thay vì cho analysis app gọi thẳng gRPC server?
6. Chọn key Kafka là gì? Ảnh hưởng thế nào tới thứ tự dữ liệu và chia partition?
7. Khởi động lại gRPC server thì lệnh cũ trong Kafka có bị chạy lại không? `auto.offset.reset` và `group.id` ảnh hưởng thế nào?
8. Nếu Kafka chết, agent có bị ảnh hưởng không?
9. Vì sao cấu hình đi qua etcd mà không đi qua gRPC như lệnh?
10. Cho phép etcd quyết định code nào được nạp vào agent có rủi ro bảo mật gì?

## 7. Checklist

**Một tuần trước**
- [ ] Đã hỏi thầy các mục ở phần 1, nhất là **hạn nộp zip**
- [ ] Tất cả yêu cầu ở phần 2 đã chạy được
- [ ] Danh sách kiểm tra ở `instruction.md` mục 9 đã đạt
- [ ] Đã tập dựng lại cluster + Kafka + etcd từ đầu ít nhất một lần

**Trước hạn nộp**
- [ ] Đã tạo `<StudentID1>_<StudentID2>.zip` đúng tên, đúng mã số sinh viên
- [ ] `unzip -l` thấy đủ code, `.proto`, YAML, JSON cấu hình, `requirements.txt`
- [ ] Không có `venv/`, `__pycache__/`
- [ ] Đã giải nén ra thư mục khác và chạy thử được
- [ ] Đã nộp, và kiểm tra lại là đã nộp thành công

**Một ngày trước demo**
- [ ] Đã diễn tập đủ kịch bản trên **tất cả** các máy, tính cả thời gian
- [ ] Đã thử trên mạng dự phòng (hotspot)
- [ ] Đã phân công ai nói phần nào
- [ ] Đã quay video dự phòng (nếu làm)

**Ngay trước khi demo**
- [ ] Các máy đã sạc đầy pin, VM đã bật
- [ ] `kubectl get nodes` cả hai `Ready`, pod Kafka và etcd Running
- [ ] `/etc/hosts` trên master có IP pod đúng của `kafka-0`, `kafka-1`, `etcd-0`
- [ ] Topic tồn tại: `kafka-topics.sh --list`
- [ ] Xóa key cũ trong etcd: `etcdctl del --prefix /monitor/`, rồi `put` config mặc định cho từng host
- [ ] `nc -zv <IP_SERVER> 50051` thành công từ mọi agent
- [ ] Đã activate venv, chữ trong terminal đủ lớn để thầy đọc
