# LAB 3 – YÊU CẦU NỘP BÀI VÀ DEMO

Cách làm chi tiết xem ở `instruction.md`.

## 1. PDF yêu cầu gì

Theo mục "Submission" trang 4 của PDF (giống hệt Lab 2):

| Hạng mục | Yêu cầu |
|---|---|
| Nộp cá nhân | **Không cần** |
| Báo cáo viết | **Không cần** |
| Hình thức làm | Theo nhóm (PDF "khuyến khích" làm chung) |
| Sản phẩm đánh giá | **Thuyết trình và demo trực tiếp** tất cả phần việc của nhóm |
| Thời điểm | **Buổi học cuối** (final class session) |
| Tính chất | Hoàn toàn là demo kỹ thuật (engineering demonstration) |

> **Khác với Lab 2:** Lab 2 chỉ cần vài máy Linux thấy nhau. Lab 3 cần thêm **cluster Kubernetes của Lab 1 đang chạy** (etcd nằm trên đó). Cluster hỏng khi IP đổi, nên đây là rủi ro lớn nhất khi demo tại lớp.

> Lab 3 và Lab 4 cùng demo ở buổi cuối, và Lab 4 là bản gộp của Lab 1–3. Nếu thầy cho demo gộp, **Lab 4 chạy được là đã cho thấy gần hết Lab 3**. Vẫn nên chuẩn bị riêng các điểm của mục 2, vì Lab 4 không nhắc tới heartbeat.

### PDF chưa nói rõ, nên hỏi thầy

- [ ] Lab 3 demo riêng hay gộp chung với Lab 2 và Lab 4
- [ ] etcd 1 node có đủ không, hay phải chạy cụm nhiều node
- [ ] Có bắt buộc **reader-writer lock**, hay `Lock` thường là được (PDF ghi "e.g.")
- [ ] Agent có bắt buộc chạy trên node trong cluster không (code dùng NodePort 32379 nên máy ngoài cluster vẫn kết nối được, xem `instruction.md` mục 3)
- [ ] Ai là bên ghi cấu hình: server, hay chỉ cần dùng `etcdctl`
- [ ] Có cần nộp source code không

## 2. Những gì phải demo được

Đây là các yêu cầu của mục 2 trong PDF:

| # | Yêu cầu | Cách cho thầy thấy |
|---|---|---|
| 1 | etcd chạy trên Kubernetes | `kubectl get pods -n etcd`, rồi `etcdctl member list -wtable` (Figure 1 PDF) |
| 2 | n agent (n = số thành viên) và 1 server trung tâm | Terminal của từng agent, server hiện đủ hostname |
| 3 | Agent gửi heartbeat vào `/monitor/heartbeat/<HOSTNAME>` | `etcdctl get --prefix /monitor/heartbeat/` thấy đủ key, `etcdctl lease list` thấy lease |
| 4 | Phát hiện node chết | `kill -9` một agent, sau khoảng TTL giây server báo `dead` |
| 5 | Agent nhận cấu hình **real-time** từ `/monitor/config/<HOSTNAME>` | `etcdctl put` đổi `interval`, log agent đổi chu kỳ ngay mà không restart |
| 6 | Cấu hình có cơ chế đồng bộ | Mở code, chỉ ra chỗ giữ read lock và write lock |
| 7 | Định dạng cấu hình tương thích ngược | Đưa vào file đúng mẫu PDF (`interval` + `metrics`) và nó chạy được |
| 8 | Server có bức tranh chung: metric + heartbeat của mọi node | Lệnh `status` của server (`instruction.md` mục 5.5) |

## 3. Cần chuẩn bị mang theo

| Thứ cần có | Ghi chú |
|---|---|
| Cluster Lab 1 chạy được, có `local-path` | **Điểm rủi ro lớn nhất**, xem mục 5 |
| `etcd.yaml` đã apply, pod `etcd-0` Running | Có sẵn lệnh apply lại trong trường hợp phải dựng lại cluster |
| Source code Lab 2 đã gắn etcd | `server.py`, `client.py`, `.proto`, code metric, code cấu hình + lock |
| `lab/venv` trên mọi máy (`bash setup_venv.sh`) | Mạng lớp có thể chậm, đừng để đến lúc đó mới cài |
| File config mẫu trong `configs/` | Có sẵn: mặc định, nhanh, thiếu trường, JSON sai, trường lạ |
| Video quay dự phòng | Không bắt buộc, nhưng có ích nếu cluster hỏng tại lớp |

Không cần báo cáo, nên **đừng tốn thời gian viết báo cáo** như Lab 1.

## 4. Kịch bản demo (khoảng 6–8 phút)

Chuẩn bị: hạ tầng đã chạy (`bash ../lab4/k8s/check.sh`). Mọi terminal: `cd ~/Project/DS/lab/lab3 && source ../venv/bin/activate`. Thay `<IP>` bằng IP Fedora.

| Bước | Làm / gõ | Điểm cần nói |
|---|---|---|
| 1 | `kubectl get pods -n etcd -o wide`, `kubectl exec -it etcd-0 -n etcd -- etcdctl member list -wtable` | etcd trên K8s (StatefulSet, PVC), Raft |
| 2 | 🟣🟠 `python client.py --server <IP>:50051 --etcd <IP>:32379` (chạy **trước** server) | |
| 3 | 🟣 `python server.py --etcd <IP>:32379 --quiet` | Server khởi động sau vẫn thấy đủ node `ALIVE` nhờ `get_prefix` |
| 4 | `kubectl exec -it etcd-0 -n etcd -- etcdctl get --prefix /monitor/heartbeat/` và `... etcdctl lease list` | Key theo hostname, gắn lease TTL |
| 5 | Server: `status` | Bảng gộp heartbeat + metric |
| 6 | Server: `config <host> {"interval": 3, "metrics": ["cpu", "memory"]}` | Agent in `updated (watch)`, đổi chu kỳ **ngay**. `status` chỉ còn cpu/memory của host đó |
| 7 | `kubectl exec -it etcd-0 -n etcd -- etcdctl put /monitor/config/<host> '{"interval": 5}'` | Agent nhận cấu hình **từ etcd**, không phải từ server. Thiếu `metrics` thì dùng mặc định (tương thích ngược) |
| 8 | Server: `config <host> {"interval": "sai"` | Agent: `cấu hình không hợp lệ, giữ cấu hình cũ` |
| 9 | Mở `rwlock.py` và `config_store.py` (`get`, `_set`) | Ai đọc, ai ghi, vì sao cần lock, ưu tiên writer |
| 10 | 🟠 `kill -9 $(pgrep -f client.py)` | Khoảng 10 giây sau server: `DEAD`. Bật lại thì `ALIVE` |
| 11 | 🟠 Ctrl+C agent | `lease revoked`, server báo `DEAD` **ngay**. So sánh với bước 10 |
| 12 | Server: `<host> uptime` | Lệnh gRPC của Lab 2 vẫn chạy |

## 5. Rủi ro khi demo tại lớp

- **IP đổi làm hỏng cluster.** Cách B: luôn dùng **cùng một hotspot điện thoại**, cả lúc tập lẫn lúc demo. Thử trước: tắt/bật hotspot, xem IP có giữ không (`../ROADMAP.md` bước 2.1).
  - IP đổi: chạy lại `bash ../lab4/k8s/master-rebuild.sh` + `worker-rebuild.sh` + `deploy.sh`, khoảng 20 phút.
  - Hôm demo: bật hotspot **trước**, 2 máy bắt hotspot, rồi `bash ../lab4/k8s/check.sh`.
- **Fedora bật lại zram swap sau reboot** làm kubelet không chạy: `sudo swapoff -a`.
- **Agent không vào được etcd:** chưa có NodePort 32379, hoặc firewall. `nc -zv <IP> 32379`.
- **Cổng 50051, venv:** như Lab 2.
- **Quay video dự phòng** ngay khi chạy được.

## 6. Câu hỏi có thể gặp

Thầy có thể hỏi những câu sau (đây là dự đoán, không phải từ PDF). Nhóm nên trả lời được:

1. etcd dùng thuật toán đồng thuận nào? Raft cần bao nhiêu node để chịu được 1 node chết? Vì sao nên chọn số lẻ?
2. Vì sao StatefulSet và headless Service, mà không dùng Deployment?
3. Lease và TTL hoạt động thế nào? Vì sao refresh ở TTL/2?
4. Khác nhau giữa tắt agent bằng `Ctrl+C` và `kill -9` về thời gian phát hiện?
5. Chọn TTL thế nào? TTL nhỏ thì sao, lớn thì sao (phát hiện nhanh hay báo nhầm)?
6. Watch khác polling ở chỗ nào? Server khởi động sau agent thì làm sao biết node nào đang sống?
7. Vì sao cấu hình cần lock? Reader-writer lock khác mutex thường thế nào? Có khả năng writer bị "đói" (starvation) không?
8. "Tương thích ngược" của định dạng cấu hình nghĩa là gì trong code của nhóm?
9. Heartbeat qua etcd khác gì việc server tự suy ra từ "lâu rồi không nhận metric"?
10. Nếu chính etcd chết thì agent và server phản ứng ra sao?

## 7. Checklist trước buổi demo

**Một tuần trước**
- [ ] Đã hỏi thầy các mục ở phần 1
- [ ] Tất cả yêu cầu ở phần 2 đã chạy được
- [ ] Danh sách kiểm tra ở `instruction.md` mục 6 đã đạt
- [ ] Đã tập dựng lại cluster + etcd từ đầu ít nhất một lần

**Một ngày trước**
- [ ] Đã diễn tập đủ kịch bản trên **tất cả** các máy, tính cả thời gian
- [ ] Đã thử trên mạng dự phòng (hotspot)
- [ ] Đã phân công ai nói phần nào
- [ ] Đã quay video dự phòng (nếu làm)

**Ngay trước khi demo**
- [ ] Các máy đã sạc đầy pin, VM đã bật
- [ ] `kubectl get nodes` cả hai `Ready`, `kubectl get pods -n etcd` Running
- [ ] `bash ../lab4/k8s/check.sh` không báo `!!`. `nc -zv <IP> 32379` thành công từ mọi agent
- [ ] Xóa key cũ cho sạch: `kubectl exec -it etcd-0 -n etcd -- etcdctl del --prefix /monitor/`
- [ ] `nc -zv <IP_SERVER> 50051` thành công từ mọi agent
- [ ] Đã activate venv, chữ trong terminal đủ lớn để thầy đọc
