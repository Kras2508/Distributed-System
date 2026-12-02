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
| `requirements.txt` | Có sẵn, đã ghim phiên bản |
| `README.md` ngắn | Không bắt buộc nhưng nên có: thứ tự chạy và lệnh chạy |
| **Không** có `venv/`, `__pycache__/`, file PDF đề | |

Lệnh đóng gói: `bash lab4/make_zip.sh <MSSV1> <MSSV2>` (chạy từ thư mục `lab/`). Lệnh tạo `lab/<MSSV1>_<MSSV2>.zip`, có `README.md`, không có venv, PDF hay `instruction.md`. Sau khi nén, **giải nén ra thư mục khác và chạy thử** để chắc không thiếu file.

### 3.2 Mang theo khi demo

| Thứ cần có | Ghi chú |
|---|---|
| Cluster chạy được, Kafka + etcd Running | **Điểm rủi ro lớn nhất**, xem mục 5 |
| n máy chạy agent, venv đã cài xong | Mỗi máy có đủ thư mục `plugin/` |
| Vài file config JSON soạn sẵn | Không plugin, có `DedupPlugin`, nhiều plugin, tên plugin sai |
| Một plugin mới **chưa nạp**, để thêm lúc demo | Cho thấy thêm tính năng mà không dừng hệ thống |
| Video quay dự phòng | Không bắt buộc, nhưng có ích nếu cluster hỏng tại lớp |

## 4. Kịch bản demo (khoảng 8–10 phút)

Chuẩn bị: `bash k8s/check.sh` không báo `!!`. Mọi terminal: `cd ~/Project/DS/lab/lab4 && source ../venv/bin/activate`. `CFG="python tools/etcd_config.py --etcd <IP>:32379"`.

| Bước | Làm / gõ | Điểm cần nói |
|---|---|---|
| 1 | Hình kiến trúc trong `README.md` | Lab 1 (K8s, Kafka) + Lab 2 (gRPC) + Lab 3 (etcd) + plugin |
| 2 | `kubectl get pods -A -o wide` | Kafka, etcd trên Kubernetes |
| 3 | 🟣 T1 `python server/server.py`. 🟣 T2 `python analysis/analysis.py --cpu-alert 80` | Server là broker, không tự xử lý dữ liệu |
| 4 | 🟣🟠 `python agent/agent.py --server <IP>:50051 --etcd <IP>:32379` | Analysis in dữ liệu của cả 2 host |
| 5 | 🟣 T3 `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic monitor-data` | Dữ liệu thật sự nằm trong Kafka |
| 6 | Analysis: `<host_bạn> uptime`, rồi `* hostname`, rồi `ghost ls` | Lệnh đi Kafka → server → đúng agent, kết quả về Kafka. Host không có thì báo lỗi |
| 7 | `$CFG put <host> configs/pdf-lab3.json` (interval 10, không plugin) | Cấu hình real-time, tương thích ngược với định dạng Lab 3 |
| 8 | `$CFG put <host> configs/dedup.json` | Agent: `loaded plugin.dedup.DedupPlugin`, `[data] sent 4/6`, `bỏ 2/6 bản ghi trùng`. Analysis thấy ít dòng hơn |
| 9 | `$CFG put <host> configs/all-plugins.json` | 4 plugin chạy theo thứ tự. Round trước Dedup thì lọc nhiều hơn |
| 10 | Tạo file `agent/plugin/<mới>.py` (chép `logger.py`, đổi tên lớp), rồi `put` config có plugin đó | **Thêm tính năng không downtime**: mục tiêu của plugin architecture |
| 11 | `$CFG put <host> configs/bad-plugin.json` | Tên sai và `os.system` bị từ chối, agent vẫn chạy. `finalize()` in thống kê các plugin bị gỡ |
| 12 | 🟠 `yes > /dev/null` | Analysis tự gửi `uptime` tới host có CPU > 80 (phân tích → điều khiển) |
| 13 | Ctrl+C agent 🟠 | Các phần khác vẫn chạy |
| 14 | Mỗi thành viên nói phần mình làm | |

## 5. Rủi ro khi demo tại lớp

- **IP đổi làm hỏng cluster.** Xem `../lab3/submission.md` mục 5 và `../ROADMAP.md` bước 2.1. Script dựng lại: `k8s/master-rebuild.sh`, `k8s/worker-rebuild.sh`, `k8s/deploy.sh`.
- **IP pod Kafka đổi** sau khi pod hoặc máy khởi động lại: server/analysis báo `Connect to kafka-0 failed`. Chạy `bash k8s/update-hosts.sh`.
- **Kafka khởi động chậm** (bầu controller): bật cluster sớm 10 phút, kiểm tra `kafka-topics.sh --list`.
- **Thiếu file plugin trên máy agent:** mỗi máy phải có đủ `agent/plugin/`. Plugin mới tạo lúc demo thì tạo trên đúng máy đó.
- **Rủi ro của Lab 2** (cổng 50051, venv) vẫn còn.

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
- [ ] Danh sách kiểm tra ở `instruction.md` mục 5 đã đạt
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
- [ ] `bash k8s/check.sh` không báo `!!` (IP, swap, `/etc/hosts`, NodePort etcd)
- [ ] Topic tồn tại: `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --list`
- [ ] Đưa mọi host về cấu hình mặc định: `python tools/etcd_config.py --etcd <IP>:32379 put '*' configs/default.json`
- [ ] `nc -zv <IP_SERVER> 50051` thành công từ mọi agent
- [ ] Đã activate venv, chữ trong terminal đủ lớn để thầy đọc
