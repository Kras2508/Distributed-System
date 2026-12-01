# LAB 3 – ETCD COORDINATOR: HƯỚNG DẪN TỰ THỰC HIỆN

Dựa theo `Distributed_System_Lab_3.pdf`. Yêu cầu nộp và demo xem ở `submission.md`.

Trong file này:
- **[PDF]** là nội dung PDF yêu cầu hoặc cung cấp.
- **[Gợi ý]** là cách làm đề xuất, PDF không bắt buộc. Nhóm có thể làm khác. Các đoạn này **chưa được chạy thử**, chỉ dùng để định hướng.
- **[Đã thử]** là điều đã kiểm tra thực tế trên máy Fedora của bạn.

---

## 1. Lab này yêu cầu gì

**[PDF]** Gắn công cụ giám sát của **Lab 2** với **etcd** (chạy trên Kubernetes của **Lab 1**). Hệ thống có **n agent** (n = số thành viên nhóm) và **1 server trung tâm**:

| Thành phần | Nhiệm vụ mới so với Lab 2 |
|---|---|
| **Agent** (client Lab 2) | Gửi **heartbeat** vào etcd ở key `/monitor/heartbeat/<HOSTNAME>` |
| | Đọc và **cập nhật cấu hình theo thời gian thực** từ key `/monitor/config/<HOSTNAME>` |
| | Cấu hình được nhiều thread dùng chung, nên **phải đồng bộ** (ví dụ reader-writer lock) |
| **Server** (server Lab 2) | Gom **dữ liệu giám sát** (gRPC) và **trạng thái heartbeat** (etcd) thành một bức tranh chung về sức khỏe hệ thống |

**[PDF]** Định dạng cấu hình (được tự thiết kế, nhưng phải **tương thích ngược** với định dạng này):
```json
{
  "interval": 10,
  "metrics": ["cpu", "memory", "disk read", "disk write", "net in", "net out"]
}
```

```
                ┌──────────── Kubernetes (Lab 1) ────────────┐
                │   etcd  /monitor/heartbeat/<host>  (TTL)   │
                │         /monitor/config/<host>     (JSON)  │
                └─────▲──────────────▲──────────────▲────────┘
          put+lease   │  watch config │   watch prefix│ heartbeat
                      │              │              │ (+ put config)
                 ┌────┴──────────────┴──┐       ┌───┴──────┐
                 │ agent A, B, ...      │──gRPC▶│  server  │
                 │ (metric + lệnh Lab 2)│◀─gRPC─│          │
                 └──────────────────────┘       └──────────┘
```

---

## 2. Thứ tự làm

| Bước | Việc | Xong khi |
|---|---|---|
| 1 | Dựng lại cluster Lab 1 (mục 3) | `kubectl get nodes` cả hai `Ready` |
| 2 | Deploy etcd (mục 4) | `etcdctl member list` giống Figure 1 của PDF |
| 3 | Cho máy ngoài pod kết nối được etcd (mục 5) | `python -c` kết nối và `get` được key |
| 4 | Chạy 3 ví dụ Python của PDF (mục 6) | Watch config, heartbeat, server thấy node sống/chết |
| 5 | Agent: heartbeat theo hostname (mục 7) | Server in `alive` / `dead` đúng hostname |
| 6 | Agent: cấu hình động có lock (mục 8) | Sửa key config, agent đổi chu kỳ và metric **không cần restart** |
| 7 | Server: bảng sức khỏe toàn hệ thống (mục 9) | Một bảng gộp metric + trạng thái của mọi node |
| 8 | Chạy đủ n agent trên nhiều máy (mục 10) | Danh sách kiểm tra mục 10 đạt hết |

---

## 3. Dựng lại cluster Lab 1

⚠️ **[Đã thử] Cluster hiện đang hỏng.** Ngày 2026-12-01, `kubectl get nodes` báo `dial tcp 10.44.39.188:6443: i/o timeout`, trong khi IP hiện tại của máy Fedora là `192.168.110.187` (`wlp3s0`). IP đổi nghĩa là cluster phải reset và dựng lại.

Làm lại theo `../lab1/instruction.md`:
1. Mục **7.1** (reset cluster), rồi từ **bước 3.1**: `kubeadm init`, gỡ taint master, Calico, worker join.
2. Mục **5.1**: cài StorageClass **`local-path`**. etcd của PDF cần nó (`storageClassName: local-path`), thiếu thì pod `Pending`.
3. Kafka **chưa cần** cho Lab 3 (Lab 4 mới cần), nhưng dựng luôn cũng không sao.

Lời khuyên: dựng cluster xong thì làm liền một mạch, và **đừng đổi mạng Wi-Fi** trong lúc làm.

---

## 4. Deploy etcd

### 4.1 Khái niệm

- **etcd:** kho key-value phân tán, dùng thuật toán đồng thuận **Raft** để mọi node thấy cùng một dữ liệu. Chính Kubernetes cũng dùng etcd làm "bộ não".
- **Key phân cấp:** key trông như đường dẫn file (`/monitor/config/node-1`), nên lấy được cả nhóm key bằng **prefix**.
- **Watch:** đăng ký nhận sự kiện khi một key (hoặc prefix) thay đổi. Đây là cách nhận cấu hình **theo thời gian thực** mà không cần hỏi liên tục.
- **Lease (TTL):** "hợp đồng thuê" có thời hạn. Key gắn với lease sẽ **tự bị xóa** khi lease hết hạn mà không được gia hạn. Đây là cơ chế heartbeat.

| Cổng | Dùng cho |
|---|---|
| 2379 | Client (etcdctl, Python) |
| 2380 | Peer (các member etcd nói chuyện với nhau) |
| 8080 | Metrics |

### 4.2 Áp dụng YAML

**[PDF]** Chép YAML trang 1–2 của PDF vào `lab/lab3/etcd.yaml` (Namespace `etcd`, headless Service `etcd-service`, StatefulSet `etcd` image `quay.io/coreos/etcd:v3.6.0`, 1 replica). Chú ý thụt lề khi chép từ PDF.

```bash
kubectl apply -f etcd.yaml
kubectl get pods -n etcd -w          # chờ etcd-0 Running
kubectl get pvc -n etcd              # etcd-data-etcd-0 phải Bound
```

**[PDF]** Kiểm tra (kết quả như Figure 1 của PDF: 1 dòng, `STATUS started`, `IS LEARNER false`):
```bash
kubectl exec -it etcd-0 -n etcd -- etcdctl member list -wtable
```

### 4.3 Thử đọc ghi bằng etcdctl

**[PDF]**
```bash
kubectl exec -it etcd-0 -n etcd -- etcdctl put <KEY> "$(cat <FILE_NAME>.json)"
kubectl exec -it etcd-0 -n etcd -- etcdctl get <KEY>
```
Ví dụ cụ thể:
```bash
echo '{"interval": 10, "metrics": ["cpu", "memory"]}' > config.json
kubectl exec -it etcd-0 -n etcd -- etcdctl put /config/monitor "$(cat config.json)"
kubectl exec -it etcd-0 -n etcd -- etcdctl get /config/monitor
kubectl exec -it etcd-0 -n etcd -- etcdctl get --prefix /monitor/     # xem mọi key của lab
kubectl exec -it etcd-0 -n etcd -- etcdctl lease list                 # xem các lease đang sống
```

`$(cat config.json)` chạy **trên máy bạn**, rồi chuỗi JSON được truyền vào pod, nên file JSON nằm trên máy bạn là đúng.

### 4.4 (Tùy chọn) etcd 3 node

**[PDF]** Tăng `replicas` và liệt kê đủ member trong `--initial-cluster`, cách nhau bởi dấu phẩy:
```
--initial-cluster=etcd-0=http://etcd-0.etcd-service.etcd.svc.cluster.local:2380,etcd-1=http://etcd-1.etcd-service.etcd.svc.cluster.local:2380,etcd-2=http://etcd-2.etcd-service.etcd.svc.cluster.local:2380
```
- Raft cần **đa số** (quorum): 3 node chịu được 1 node chết. 2 node **không** chịu được node nào chết, nên số lẻ là hợp lý.
- Nếu đã chạy bản 1 node, phải **xóa PVC cũ** (`kubectl delete pvc -n etcd --all`) trước khi đổi sang 3 node. Dữ liệu cũ ghi rằng cluster chỉ có 1 member, nên member mới sẽ không vào được.
- PDF không bắt buộc 3 node. Làm được thì demo "tắt 1 pod etcd mà hệ thống vẫn chạy" sẽ rất thuyết phục.

---

## 5. Cho Python kết nối được etcd

**[PDF]** "endpoint url của etcd lấy tương tự như Kafka", tức là cách Lab 1 mục 5.5: lấy IP pod rồi thêm vào `/etc/hosts`.

```bash
kubectl get pods -n etcd -o wide        # lấy IP của etcd-0
```
Thêm vào `/etc/hosts` của **máy chạy agent hoặc server**:
```text
<POD_ETCD_0_IP> etcd-0 etcd-0.etcd-service.etcd.svc.cluster.local
```

Giới hạn của cách này (giống Kafka ở Lab 1):
- Chỉ **node trong cluster** (master Fedora, worker Ubuntu) mới có route tới IP pod qua Calico. Máy bạn cùng nhóm **không nằm trong cluster** thì không tới được.
- IP pod đổi khi pod bị tạo lại, phải sửa lại `/etc/hosts`.

**[Gợi ý]** Nếu có agent chạy ngoài cluster, thêm một Service **NodePort** cho cổng 2379 rồi cho agent kết nối `<IP_MASTER>:<NodePort>`:
```yaml
apiVersion: v1
kind: Service
metadata:
  name: etcd-client
  namespace: etcd
spec:
  type: NodePort
  selector:
    app: etcd
  ports:
    - name: client
      port: 2379
      targetPort: 2379
      nodePort: 32379
```
etcd khác Kafka ở chỗ client **không bị chuyển hướng** sang địa chỉ "advertised", nên NodePort dùng được với etcd. **Nên truyền host và port của etcd bằng tham số dòng lệnh**, đừng ghi cứng `etcd-0`.

Kiểm tra nhanh từ máy agent:
```bash
nc -zv etcd-0 2379                    # hoặc nc -zv <IP_MASTER> 32379
python -c "import etcd3; c = etcd3.client(host='etcd-0', port=2379); print(c.status().version)"
```

---

## 6. Chạy 3 ví dụ của PDF

### 6.1 Môi trường Python

**[PDF]** `pip install etcd3` (PDF ghi `# version 0.12.0`).

**[Đã thử]** Dùng chung venv Python 3.10 của Lab 2, cài thêm:
```bash
cd ~/Project/DS/lab/lab2 && source venv/bin/activate
pip install "etcd3==0.12.0"
python -c "import etcd3, grpc; print('ok', grpc.__version__)"     # ok 1.48.2
```
- `etcd3==0.12.0` cài được và import được cùng `grpcio==1.48.2`, `protobuf==3.20.3`.
- ⚠️ Nếu `protobuf` bị nâng lên **4.x** (do cài gói khác), `import etcd3` sẽ **lỗi** (`Descriptors cannot be created directly`). Khi đó cài lại `pip install "protobuf==3.20.3"`. Đây là lý do PDF Lab 2 ghim phiên bản "để tương thích với các bài sau".
- Có thể chép venv sang thư mục `lab3` bằng cách tạo venv mới với cùng các lệnh. Đừng copy thư mục venv.

### 6.2 Ví dụ 1: watch cấu hình

**[PDF]** Code trang 2–3: đọc key `/config/monitor`, rồi `add_watch_callback` để mỗi khi key bị `put` thì `config_value` được cập nhật.

Thử: chạy script, rồi ở terminal khác `etcdctl put /config/monitor '{"interval": 3}'`. Dòng `Using config: ...` phải đổi ngay ở lần in kế tiếp.

### 6.3 Ví dụ 2: gửi heartbeat

**[PDF]** Code trang 3: tạo lease TTL 5 giây, `put` key `/monitor/heartbeat/node-1` gắn lease, `refresh()` lease mỗi 2.5 giây.

### 6.4 Ví dụ 3: server theo dõi heartbeat

**[PDF]** Code trang 3: `add_watch_prefix_callback("/monitor/heartbeat/", ...)`. `PutEvent` nghĩa là node sống, `DeleteEvent` nghĩa là key bị xóa (node chết).

Thử theo thứ tự:
1. Chạy ví dụ 3 (server), rồi ví dụ 2 (heartbeat). Server in `[+] Node node-1 alive` khoảng mỗi 2.5 giây.
2. **`Ctrl+C` ví dụ 2:** code gọi `lease.revoke()`, key bị xóa **ngay**, server in `[-] Node node-1 dead`.
3. **Giết hẳn tiến trình** (`kill -9 <PID>`, hoặc rút mạng): không có ai revoke, nên server chỉ báo `dead` **sau khoảng 5 giây** (khi TTL hết). Đây mới là trường hợp "node chết" thật, nên demo cái này.

### 6.5 Những điểm cần biết về code của PDF

| Chỗ | Vấn đề và cách xử lý |
|---|---|
| `while True: pass` ở ví dụ 3 | Chiếm **100% một nhân CPU**, làm sai số liệu CPU của chính máy đó. Thay bằng `time.sleep(1)` |
| Callback của watch | etcd3 gọi callback ở **một thread khác**. Đây chính là lý do PDF yêu cầu lock cho cấu hình |
| Server khởi động sau agent | Watch chỉ thấy **thay đổi từ lúc bắt đầu watch**. Khi khởi động, server phải `get_prefix` để biết node nào đang sống, rồi mới watch |
| Ví dụ 1 lúc key chưa có | `config_value = {}`, nên code phải có **giá trị mặc định** |
| JSON sai | `json.loads` ném lỗi trong callback. Bắt lỗi và **giữ cấu hình cũ**, đừng để agent chết |
| `DeleteEvent` của config | Ví dụ 1 bỏ qua. Nên quyết định: xóa config thì quay về mặc định |

---

## 7. Agent: heartbeat

**[PDF]** Key là `/monitor/heartbeat/<HOSTNAME>`. Lấy hostname bằng `socket.gethostname()`, **giống hostname gửi qua gRPC ở Lab 2**, để server ghép được hai nguồn dữ liệu.

**[Gợi ý]**
- Chạy heartbeat ở **thread riêng**, tách khỏi vòng lặp metric. Nếu thu thập metric bị chậm (iostat, ifstat mất khoảng 1 giây mỗi lệnh), heartbeat vẫn đều.
- Giá trị heartbeat nên có thêm thông tin, ví dụ `{"status": "alive", "ts": ..., "interval": <chu kỳ đang dùng>}`. Server hiển thị được agent đang dùng cấu hình nào, rất tiện khi demo cấu hình động.
- Chọn TTL nhỏ (5–10 giây) để demo nhanh, và refresh ở khoảng TTL/2 như PDF.
- Nếu etcd tạm mất kết nối lâu hơn TTL, lease đã hết hạn và `refresh()` không còn tác dụng. Bắt lỗi và **tạo lease mới** thay vì để thread heartbeat chết.
- Khi tắt agent bình thường, `revoke()` lease để server báo `dead` ngay.

---

## 8. Agent: cấu hình động

### 8.1 Luồng xử lý

**[PDF]** Key là `/monitor/config/<HOSTNAME>`. Agent:
1. Khi khởi động: `get` key. Không có thì dùng **mặc định** (ví dụ `interval=10`, đủ 6 metric).
2. `add_watch_callback` trên key đó. Có `PutEvent` thì parse JSON và thay cấu hình.
3. Vòng lặp metric (Lab 2) mỗi lần lặp **đọc cấu hình hiện tại**: chờ `interval` giây, và chỉ thu thập các metric trong `metrics`.

### 8.2 Đồng bộ

**[PDF]** Cấu hình được nhiều thread đọc (thread metric, thread heartbeat, có thể cả thread lệnh gRPC) và một thread ghi (callback watch), nên phải có cơ chế đồng bộ, ví dụ **reader-writer lock**.

- **Reader-writer lock:** nhiều thread đọc cùng lúc được, nhưng khi có thread ghi thì độc quyền. Python **không có sẵn** RW lock trong thư viện chuẩn, nên phải tự viết bằng `threading.Condition`, hoặc dùng `threading.Lock` thường (đơn giản và đủ đúng, vì đọc cấu hình rất nhanh).
- **[Gợi ý]** Khung RW lock:
  ```text
  RWLock:
      cond = Condition(); readers = 0; writing = False
      acquire_read:  với cond: chờ đến khi not writing; readers += 1
      release_read:  với cond: readers -= 1; nếu readers == 0: notify_all
      acquire_write: với cond: chờ đến khi not writing và readers == 0; writing = True
      release_write: với cond: writing = False; notify_all
  ```
- Nguyên tắc: **ghi thì thay cả đối tượng cấu hình mới**, đừng sửa từng trường. Đọc thì **chép ra biến cục bộ** rồi nhả lock ngay, đừng giữ lock trong lúc chạy iostat hay gửi gRPC.
- Khi demo, nên chỉ ra được dòng code nào giữ read lock và dòng nào giữ write lock. PDF in đậm chữ **synchronization**, nên thầy rất có thể hỏi.

### 8.3 Đổi chu kỳ có hiệu lực ngay

Nếu vòng lặp đang `time.sleep(60)` mà cấu hình đổi thành `interval=5`, agent phải đợi hết 60 giây mới thấy thay đổi. **[Gợi ý]** Thay `time.sleep` bằng `threading.Event().wait(interval)`, và trong callback gọi `event.set()` để đánh thức vòng lặp.

### 8.4 Tương thích ngược

**[PDF]** Được tự thiết kế định dạng, nhưng phải tương thích ngược. Hiểu là: **file JSON đúng mẫu của PDF vẫn phải chạy được** với agent của nhóm.

| Tình huống | Agent nên làm |
|---|---|
| Thiếu `interval` hoặc `metrics` | Dùng giá trị mặc định cho trường đó |
| Có trường lạ (ví dụ `plugins` của Lab 4) | Bỏ qua, không lỗi |
| `interval` không phải số dương | Bỏ qua cấu hình mới, giữ cấu hình cũ, in cảnh báo |
| Tên metric lạ trong `metrics` | Bỏ qua metric đó |

Chú ý tên metric của PDF có **dấu cách** (`"disk read"`, `"net in"`). Nếu Lab 2 đặt tên khác (`disk_read`, `net_in`) thì cần một bảng ánh xạ. Dùng thẳng tên của PDF cho mọi chỗ là đơn giản nhất.

---

## 9. Server: bức tranh toàn hệ thống

**[PDF]** Server gom **dữ liệu giám sát** và **trạng thái heartbeat** của mọi node để có "global view of system health".

Server giờ có hai nguồn dữ liệu:

| Nguồn | Cách nhận | Lưu gì |
|---|---|---|
| Metric | gRPC `ReportMetric` của Lab 2 | Giá trị mới nhất của từng `(hostname, metric)` và thời điểm nhận |
| Heartbeat | etcd: `get_prefix` lúc khởi động, rồi `add_watch_prefix_callback` | `alive` / `dead` và lần heartbeat cuối |

**[Gợi ý]** Cứ vài giây in một bảng như sau. Cả callback etcd và handler gRPC đều ghi vào bảng này từ các thread khác nhau, nên **cũng cần lock** ở server.
```
HOST        STATUS  LAST_HB  INTERVAL  cpu    memory  disk read  disk write  net in  net out
fedora      alive   1s ago   10        12.5   61.2    0.0        296.0       3.1     1.2
ubuntu-vm   DEAD    14s ago  5         -      -       -          -           -       -
```

**"Server định nghĩa cấu hình"** ([PDF]: "each monitoring agent operates based on the configuration defined by the server"). **[Gợi ý]** Cho server một lệnh nhập từ bàn phím (cạnh lệnh điều khiển của Lab 2), ví dụ `config <hostname> <json>`, để `put` vào `/monitor/config/<hostname>`. Như vậy khi demo không phải `kubectl exec ... etcdctl put` dài dòng. Vẫn nên giữ cách dùng `etcdctl` để chứng minh agent nhận cấu hình **từ etcd**, không phải từ server.

Nếu một node `dead` theo heartbeat nhưng vẫn gửi metric (hoặc ngược lại), đó là tình huống thú vị để nói khi demo: hai kênh độc lập, kênh nào hỏng thì server biết kênh đó.

---

## 10. Chạy với đủ n agent

**[Gợi ý]** Tham số dòng lệnh:
```bash
python server.py --port 50051 --etcd etcd-0:2379
python client.py --server <IP_SERVER>:50051 --etcd etcd-0:2379 --interface wlp3s0
```

Danh sách kiểm tra chức năng:
- [ ] etcd chạy trên Kubernetes, `etcdctl member list` có member `started`
- [ ] Mỗi agent tạo key `/monitor/heartbeat/<HOSTNAME>` gắn lease (xem bằng `etcdctl get --prefix /monitor/heartbeat/`)
- [ ] Server thấy **mọi** agent `alive`, đúng hostname
- [ ] `kill -9` một agent: sau khoảng TTL giây server báo `dead`, các agent khác không ảnh hưởng
- [ ] Bật lại agent đó: server báo `alive` lại
- [ ] Khởi động server **sau** các agent: server vẫn thấy đủ các node đang sống
- [ ] `put` config đổi `interval`: agent đổi chu kỳ gửi **ngay**, không restart
- [ ] `put` config bớt metric: server chỉ còn nhận các metric đó từ agent này
- [ ] Đổi config của một agent không ảnh hưởng agent khác
- [ ] Config đúng mẫu PDF chạy được, config thiếu trường dùng mặc định, JSON sai không làm agent chết
- [ ] Có lock (RW lock hoặc Lock) cho cấu hình ở agent, và cho bảng trạng thái ở server
- [ ] Lệnh điều khiển qua gRPC bidirectional streaming của Lab 2 vẫn chạy

---

## 11. Cấu trúc thư mục gợi ý

```
lab/lab3/
├── Distributed_System_Lab_3.pdf
├── instruction.md
├── submission.md
├── etcd.yaml              # YAML của PDF (+ NodePort nếu dùng)
├── config.json            # cấu hình mẫu đúng định dạng PDF
├── requirements.txt       # 3 bản ghim của Lab 2 + etcd3==0.12.0
├── examples/              # 3 ví dụ của PDF, để chạy thử mục 6
├── monitor.proto          # chép từ Lab 2
├── monitor_pb2.py         # sinh tự động
├── monitor_pb2_grpc.py    # sinh tự động
├── server.py
├── client.py
├── metrics.py             # từ Lab 2
├── config_store.py        # cấu hình + RW lock + watch
└── rwlock.py
```

---

## 12. Bảng lỗi nhanh

| Triệu chứng | Kiểm tra |
|---|---|
| `kubectl`: `dial tcp ...:6443: i/o timeout` | IP master đã đổi, cluster cần dựng lại (mục 3) |
| Pod `etcd-0` `Pending` | Chưa có StorageClass `local-path`, hoặc master còn taint. `kubectl describe pod etcd-0 -n etcd` |
| Pod `CrashLoopBackOff` sau khi đổi số replica | PVC cũ còn dữ liệu cluster 1 node. Xóa PVC (mục 4.4) |
| Python: `ConnectionFailedError` | Sai `/etc/hosts`, IP pod đã đổi, hoặc máy không nằm trong cluster (mục 5) |
| `import etcd3` lỗi `Descriptors cannot be created directly` | `protobuf` bị nâng lên 4.x. Cài lại `protobuf==3.20.3` |
| `ModuleNotFoundError: etcd3` | Chưa activate venv, hoặc chưa cài |
| Callback watch không bao giờ chạy | Sai key (thừa hoặc thiếu `/` cuối), hoặc hostname ở agent khác hostname trong key |
| Server không thấy node đã sống từ trước | Thiếu `get_prefix` lúc khởi động (mục 6.5) |
| `dead` đến rất chậm hoặc không đến | Tắt bằng `Ctrl+C` thì đến ngay. `kill -9` thì phải đợi TTL. Kiểm tra `etcdctl lease list` |
| Server dùng 100% CPU | `while True: pass` của PDF (mục 6.5) |
| Đổi `interval` nhưng agent chậm phản ứng | Đang `sleep` hết chu kỳ cũ (mục 8.3) |
