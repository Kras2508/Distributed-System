# LAB 3 – ETCD COORDINATOR

Dựa theo `Distributed_System_Lab_3.pdf`. Các bước chạy nhanh xem `../ROADMAP.md` bước 2–4. Demo xem `submission.md`.

**[Đã thử]** Code trong thư mục này đã chạy ngày 2026-12-02 với etcd 3.6.0 trong podman, thay cho Kubernetes:
- Server khởi động **sau** agent vẫn thấy đủ node.
- Đổi config có hiệu lực ngay. JSON sai thì agent giữ cấu hình cũ. Trường lạ được bỏ qua.
- `kill -9` agent: 4 giây sau (bằng TTL) server báo DEAD.
- `kill`/Ctrl+C: lease bị revoke, key bị xóa ngay.

Phần deploy etcd lên Kubernetes **chưa chạy thử** vì cluster đang hỏng.

---

## 1. PDF yêu cầu gì

Gắn công cụ giám sát Lab 2 với **etcd** (chạy trên Kubernetes). Hệ thống có n agent (n = số thành viên) và 1 server:
- Mỗi node gửi **heartbeat** vào `/monitor/heartbeat/<HOSTNAME>`.
- Mỗi node nhận và cập nhật **cấu hình real-time** từ `/monitor/config/<HOSTNAME>`. Cấu hình được nhiều thread dùng, nên **phải đồng bộ** (ví dụ reader-writer lock).
- Server gom **dữ liệu giám sát + trạng thái heartbeat** thành bức tranh chung về sức khỏe hệ thống.
- Định dạng cấu hình được tự thiết kế, nhưng phải **tương thích ngược** với `{"interval": 10, "metrics": [...]}`.

## 2. Code đã có

| File | Làm gì |
|---|---|
| `etcd.yaml` | Manifest của PDF (Namespace, headless Service, StatefulSet 1 replica, `local-path`) |
| `etcd-nodeport.yaml` | Mở etcd ra ngoài cluster ở `<IP_MASTER>:32379` |
| `examples/` | 3 ví dụ của PDF (watch config, heartbeat, server theo dõi heartbeat). Host etcd đọc từ biến môi trường |
| `rwlock.py` | Reader-writer lock, ưu tiên writer |
| `config_store.py` | Đọc cấu hình từ etcd, watch, kiểm tra hợp lệ, tương thích ngược, có RW lock |
| `heartbeat.py` | Lease TTL, refresh mỗi TTL/2, tạo lease mới khi mất etcd, revoke khi tắt |
| `client.py` | Agent Lab 2 + cấu hình động + heartbeat |
| `server.py` | Server Lab 2 + bảng sức khỏe hệ thống + lệnh `config` ghi vào etcd |
| `configs/*.json` | Cấu hình mẫu để demo: mặc định, nhanh, thiếu trường, JSON sai, có trường lạ |
| `metrics.py`, `monitor.proto` | Giống Lab 2 |

## 3. Hạ tầng

Dùng chung script với Lab 4 (`../ROADMAP.md` bước 2–3):
```bash
cd ~/Project/DS/lab/lab4
bash k8s/deploy.sh      # deploy cả etcd + Kafka + NodePort 32379
```
Chỉ muốn etcd: `kubectl apply -f etcd.yaml -f etcd-nodeport.yaml` (cần có StorageClass `local-path`).

Kiểm tra theo PDF (Figure 1):
```bash
kubectl exec -it etcd-0 -n etcd -- etcdctl member list -wtable
kubectl exec -it etcd-0 -n etcd -- etcdctl put /config/monitor "$(cat configs/default.json)"
kubectl exec -it etcd-0 -n etcd -- etcdctl get --prefix /monitor/
kubectl exec -it etcd-0 -n etcd -- etcdctl lease list
```

**Vì sao NodePort:** PDF nói "endpoint lấy như Kafka", tức sửa `/etc/hosts` với IP pod. Nhưng IP pod **chỉ truy cập được từ node trong cluster**, và đổi mỗi khi pod bị tạo lại. Với NodePort, mọi máy (kể cả máy bạn cùng nhóm không nằm trong cluster) dùng `<IP_MASTER>:32379`, và IP pod đổi cũng không sao. etcd dùng NodePort được, còn Kafka thì không, vì client Kafka bị chuyển hướng sang địa chỉ "advertised" (tên DNS trong cluster), còn etcd thì không.

## 4. Chạy

```bash
cd ~/Project/DS/lab/lab3 && source ../venv/bin/activate
python server.py --etcd <IP_MASTER>:32379 [--port 50051] [--table-interval 20] [--quiet]
python client.py --server <IP_MASTER>:50051 --etcd <IP_MASTER>:32379 [--ttl 10] [--hostname tên]
```

Lệnh gõ trên terminal của server:

| Lệnh | Tác dụng |
|---|---|
| `status` | Bảng: host, alive/DEAD, lần heartbeat cuối, lần nhận dữ liệu cuối, interval đang dùng, giá trị 6 metric |
| `config <host>` | Xem cấu hình trong etcd |
| `config <host> <json>` | `put` vào `/monitor/config/<host>` |
| `config * <json>` | Ghi cho mọi host đã biết |
| `config <host> delete` | Xóa key, agent quay về mặc định |
| `list`, `<host> <lệnh>`, `* <lệnh>` | Như Lab 2 |

Bảng tự in mỗi 20 giây (`--table-interval 0` để tắt). `--quiet` để không in từng batch metric.

Ví dụ của PDF: `ETCD_HOST=<IP_MASTER> ETCD_PORT=32379 python examples/monitor_heartbeats.py`.

---

## 5. Giải thích (để trả lời thầy)

### 5.1 etcd

- Kho key-value phân tán, đồng thuận bằng **Raft**: mọi member thấy cùng dữ liệu. Ghi chỉ thành công khi **đa số** member đồng ý, nên 3 member chịu được 1 member chết, còn 2 member không chịu được member nào chết. Vì vậy nên chọn số lẻ.
- Key phân cấp như đường dẫn, nên đọc được cả nhóm key bằng prefix (`/monitor/heartbeat/`).
- **Watch:** nhận sự kiện khi key đổi, thay cho polling.
- **Lease (TTL):** key gắn lease **tự bị xóa** khi lease hết hạn mà không được refresh.
- StatefulSet + headless Service: mỗi pod có **tên cố định** (`etcd-0`) và DNS cố định (`etcd-0.etcd-service.etcd.svc.cluster.local`), cùng ổ đĩa riêng (PVC). Raft cần danh tính member ổn định, nên không dùng Deployment.

### 5.2 Heartbeat (`heartbeat.py`)

- Agent tạo lease TTL (mặc định 10 giây; ban đầu là 6 nhưng VM worker quá tải bị khựng 6 giây gây báo DEAD nhầm), `put` key `/monitor/heartbeat/<HOSTNAME>` gắn lease, rồi refresh mỗi TTL/2. Refresh ở TTL/2 để còn dư thời gian nếu một lần refresh bị chậm.
- Giá trị key là JSON gồm `status`, `ts`, cùng `interval` và `metrics` đang dùng, nên server hiển thị được agent đang chạy cấu hình nào.
- **Agent chết thật** (`kill -9`, mất mạng): không ai refresh, sau TTL giây etcd xóa key, server nhận `DeleteEvent` và báo **DEAD**.
- **Agent tắt bình thường** (Ctrl+C hoặc `kill`): `lease.revoke()`, key bị xóa **ngay**.
- Mất etcd lâu hơn TTL thì lease cũ đã hết hạn. Code bắt lỗi và **tạo lease mới**, thread heartbeat không chết.
- Heartbeat chạy ở **thread riêng**, nên không bị chậm theo việc thu thập metric.
- Chọn TTL: nhỏ thì phát hiện nhanh nhưng dễ báo nhầm khi mạng chập chờn, lớn thì ngược lại.

### 5.3 Cấu hình real-time (`config_store.py`)

1. Khởi động: `get /monitor/config/<HOSTNAME>`. Chưa có thì dùng mặc định `{"interval": 10, "metrics": [đủ 6]}`.
2. `add_watch_callback`: `PutEvent` thì parse, kiểm tra, rồi thay cấu hình. `DeleteEvent` thì về mặc định.
3. Vòng lặp metric đọc `config.get()` mỗi chu kỳ. Thay vì `time.sleep(interval)`, vòng lặp dùng `config.wait(interval)` (một `threading.Event`): cấu hình đổi thì **thức dậy ngay**. Đổi `interval` 60 → 3 giây cũng không phải chờ hết 60 giây.

**Tương thích ngược** (`normalize`):

| Tình huống | Xử lý |
|---|---|
| JSON đúng mẫu PDF | Chạy bình thường |
| Thiếu `interval` hoặc `metrics` | Dùng mặc định cho trường đó |
| Trường lạ (ví dụ `plugins` của Lab 4) | Giữ nhưng không dùng |
| JSON sai, `interval` không phải số dương, `metrics` không phải list | **Giữ cấu hình cũ**, in cảnh báo |
| Tên metric lạ | Bỏ qua metric đó. `disk_read` được hiểu là `disk read` |

### 5.4 Đồng bộ (PDF in đậm "synchronization")

- **Ai đọc:** thread metric, thread heartbeat (lấy `interval` để báo cáo). **Ai ghi:** callback watch, chạy trong **thread riêng của thư viện etcd3**.
- `rwlock.py`: nhiều reader cùng lúc, writer độc quyền. **Ưu tiên writer**: có writer đang chờ thì reader mới phải đợi, nên writer không bị "đói" (starvation). Python không có RW lock sẵn, nên code tự viết bằng `threading.Condition`.
- `get()` giữ **read lock** chỉ để chép cấu hình (`deepcopy`) rồi nhả ngay, không giữ lock trong lúc chạy iostat hay gửi gRPC. `_set()` giữ **write lock** và **thay cả đối tượng**, không sửa từng trường.
- Server cũng có lock (`HealthView._lock`), vì handler gRPC và callback etcd cùng ghi vào bảng trạng thái.

### 5.5 Server: bức tranh toàn hệ thống (`server.py`)

- **Nguồn 1, metric:** gRPC `ReportMetrics` như Lab 2.
- **Nguồn 2, heartbeat:** `add_watch_prefix_callback("/monitor/heartbeat/")` **rồi** `get_prefix`. Watch chỉ thấy thay đổi từ lúc bắt đầu, nên phải đọc các node đã sống từ trước (trường hợp server khởi động sau agent). Watch trước rồi mới get thì không lọt sự kiện nào.
- Chỉ in khi trạng thái **chuyển** (`ALIVE`, `DEAD`), không in mỗi lần heartbeat.
- Hai kênh độc lập. Node có thể `DEAD` theo heartbeat nhưng vẫn gửi metric, hoặc ngược lại. Server biết kênh nào hỏng.
- "Configuration defined by the server": lệnh `config` ghi thẳng vào etcd. Agent vẫn chỉ nhận cấu hình **từ etcd** (thử bằng `etcdctl put` cũng thấy giống hệt).

### 5.6 Code PDF đã sửa

`examples/monitor_heartbeats.py`: `while True: pass` chiếm 100% một nhân CPU (làm sai cả metric CPU), nên đổi thành `time.sleep(1)`.

### 5.7 Thư viện

**[Đã thử]** `etcd3==0.12.0` chạy với `grpcio==1.48.2` và `protobuf==3.20.3`. Nếu `protobuf` bị nâng lên 4.x thì `import etcd3` lỗi `Descriptors cannot be created directly`.

---

## 6. Danh sách kiểm tra

- [ ] `etcdctl member list` có member `started`
- [ ] `etcdctl get --prefix /monitor/heartbeat/ --keys-only` có key của **mọi** agent. `etcdctl lease list` có lease
- [ ] `status` thấy mọi node `alive`
- [ ] `kill -9` một agent: khoảng 10 giây sau server báo `DEAD`. Bật lại thì server báo `ALIVE`
- [ ] Khởi động lại server khi agent đang chạy: server vẫn thấy đủ node
- [ ] `config <host> {"interval": 3, ...}`: agent đổi chu kỳ **ngay**
- [ ] Bớt metric: server chỉ còn nhận metric đó từ agent này, agent khác không đổi
- [ ] Config thiếu trường, JSON sai, trường lạ: agent không chết, in đúng thông báo
- [ ] Lệnh gRPC của Lab 2 vẫn chạy

## 7. Bảng lỗi nhanh

| Triệu chứng | Kiểm tra |
|---|---|
| `Không kết nối được etcd ở ...:32379` | Chưa apply `etcd-nodeport.yaml`, pod chưa Running, firewall. `nc -zv <IP_MASTER> 32379` |
| Pod `etcd-0` `Pending` | Thiếu StorageClass `local-path`, hoặc master còn taint. `kubectl describe pod etcd-0 -n etcd` |
| Pod `CrashLoopBackOff` sau khi đổi số replica | PVC cũ còn dữ liệu cluster 1 member: `kubectl delete pvc -n etcd --all` |
| `import etcd3` lỗi `Descriptors cannot be created directly` | `pip install protobuf==3.20.3` |
| Đổi config nhưng agent không phản ứng | Sai hostname trong key. Xem tên trong `status` hoặc `etcdctl get --prefix /monitor/ --keys-only` |
| `DEAD` không đến | Agent vẫn sống. Kiểm tra `etcdctl lease list` và `etcdctl lease timetolive <id>` |
