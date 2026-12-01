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
- [ ] Agent có bắt buộc chạy trên node trong cluster không (máy ngoài cluster khó kết nối etcd, xem `instruction.md` mục 5)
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
| 8 | Server có bức tranh chung: metric + heartbeat của mọi node | Bảng trạng thái của server (`instruction.md` mục 9) |

## 3. Cần chuẩn bị mang theo

| Thứ cần có | Ghi chú |
|---|---|
| Cluster Lab 1 chạy được, có `local-path` | **Điểm rủi ro lớn nhất**, xem mục 5 |
| `etcd.yaml` đã apply, pod `etcd-0` Running | Có sẵn lệnh apply lại trong trường hợp phải dựng lại cluster |
| Source code Lab 2 đã gắn etcd | `server.py`, `client.py`, `.proto`, code metric, code cấu hình + lock |
| venv đã cài đủ (bản ghim Lab 2 + `etcd3==0.12.0`) | Mạng lớp có thể chậm, đừng để đến lúc đó mới cài |
| Vài file config JSON soạn sẵn | Ví dụ: `interval` 3 giây, bớt metric, thiếu trường, JSON sai. Demo chỉ việc `put` |
| Video quay dự phòng | Không bắt buộc, nhưng có ích nếu cluster hỏng tại lớp |

Không cần báo cáo, nên **đừng tốn thời gian viết báo cáo** như Lab 1.

## 4. Kịch bản demo gợi ý

PDF không quy định kịch bản. Đây là gợi ý, khoảng 6–8 phút:

| Bước | Làm gì | Điểm cần nói |
|---|---|---|
| 1 | Sơ đồ kiến trúc: agent, server, etcd trên K8s | Hai kênh: gRPC cho dữ liệu và lệnh, etcd cho heartbeat và cấu hình |
| 2 | `kubectl get pods -n etcd` và `member list` | etcd chạy trên cluster, dùng Raft |
| 3 | Khởi động server, rồi từng agent | Server báo từng node `alive` |
| 4 | `etcdctl get --prefix /monitor/` | Key heartbeat theo hostname, gắn lease có TTL |
| 5 | `etcdctl put /monitor/config/<host>` đổi `interval` 10 → 3 | Agent đổi chu kỳ ngay, nhờ watch, không phải polling |
| 6 | `put` config bớt metric, chỉ còn `cpu` | Server chỉ còn nhận `cpu` từ node đó, các node khác không đổi |
| 7 | `put` một config thiếu trường, rồi một JSON sai | Dùng mặc định, giữ cấu hình cũ, agent không chết |
| 8 | Mở code lock | Vì sao cần đồng bộ: callback watch chạy ở thread khác |
| 9 | `kill -9` một agent | Sau khoảng TTL giây server báo `dead`. So với `Ctrl+C` (revoke, báo ngay) |
| 10 | Khởi động lại server khi agent đang chạy | Server vẫn thấy đủ node nhờ `get_prefix` lúc khởi động |
| 11 | Gửi một lệnh qua gRPC như Lab 2 | Tính năng cũ vẫn còn |
| 12 | Mỗi thành viên nói phần mình làm | PDF yêu cầu trình bày "all aspects" |

## 5. Rủi ro khi demo tại lớp

- **IP đổi làm hỏng cluster:** đây là chuyện **đã xảy ra** (ngày 2026-12-01 cluster không truy cập được vì IP master đổi từ `10.44.39.188` sang `192.168.110.187`). Cách giảm rủi ro:
  - Thử trước: mang máy đến lớp, bắt Wi-Fi lớp, xem cluster có còn sống không.
  - Dùng hotspot điện thoại cố định cho cả hai máy, cả khi tập ở nhà, để IP giống nhau.
  - Tập dựng lại cluster đến mức làm trong 10–15 phút, có sẵn danh sách lệnh.
  - Quay video dự phòng.
- **IP pod etcd đổi** sau khi cluster hoặc pod khởi động lại: sửa lại `/etc/hosts` (hoặc dùng NodePort, xem `instruction.md` mục 5).
- **Agent trên máy ngoài cluster** không tới được IP pod. Kiểm tra trước bằng `nc -zv`.
- **Cổng 50051 của gRPC** vẫn có rủi ro như Lab 2.
- **Lỡ khởi động lại máy:** activate lại venv, kiểm tra lại `kubectl get nodes`.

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
- [ ] Danh sách kiểm tra ở `instruction.md` mục 10 đã đạt
- [ ] Đã tập dựng lại cluster + etcd từ đầu ít nhất một lần

**Một ngày trước**
- [ ] Đã diễn tập đủ kịch bản trên **tất cả** các máy, tính cả thời gian
- [ ] Đã thử trên mạng dự phòng (hotspot)
- [ ] Đã phân công ai nói phần nào
- [ ] Đã quay video dự phòng (nếu làm)

**Ngay trước khi demo**
- [ ] Các máy đã sạc đầy pin, VM đã bật
- [ ] `kubectl get nodes` cả hai `Ready`, `kubectl get pods -n etcd` Running
- [ ] `/etc/hosts` có IP pod `etcd-0` đúng, `nc -zv etcd-0 2379` thành công từ mọi agent
- [ ] Xóa key cũ cho sạch: `etcdctl del --prefix /monitor/`
- [ ] `nc -zv <IP_SERVER> 50051` thành công từ mọi agent
- [ ] Đã activate venv, chữ trong terminal đủ lớn để thầy đọc
