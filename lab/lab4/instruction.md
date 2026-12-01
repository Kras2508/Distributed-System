# LAB 4 – PLUGIN ARCHITECTURE + TÍCH HỢP: HƯỚNG DẪN TỰ THỰC HIỆN

Dựa theo `Distributed_System_Lab_4.pdf`. Yêu cầu nộp và demo xem ở `submission.md`.

Trong file này:
- **[PDF]** là nội dung PDF yêu cầu hoặc cung cấp.
- **[Gợi ý]** là cách làm đề xuất, PDF không bắt buộc. Nhóm có thể làm khác. Các đoạn này **chưa được chạy thử**, chỉ dùng để định hướng.
- **[Đã thử]** là điều đã kiểm tra thực tế trên máy Fedora của bạn.

---

## 1. Lab này yêu cầu gì

**[PDF]** Đây là bài **gộp tất cả các lab**: Kubernetes + Kafka (Lab 1), gRPC + giám sát Linux (Lab 2), etcd (Lab 3), và thêm **kiến trúc plugin**. Kiến trúc theo Figure 1 của PDF:

```
 ┌──── Node (n máy) ────┐                         ┌─ Kafka (K8s) ─┐  produce cmd   ┌─────────────┐
 │ Monitor Agent        │  send data ─▶ ┌───────┐ │               │ ◀───────────── │  Analyze    │
 │  ├ Collect Module    │               │ gRPC  │─┼─▶ topic data ─┼──────────────▶ │ Application │
 │  ├ Plugin Module     │ ◀─ send cmd ─ │server │◀┼── topic cmd   │  consume data  │ (in stdout) │
 │  └ RPC Module        │               └───────┘ └───────────────┘                └─────────────┘
 └──────────▲───────────┘
            │ update configurations      ┌─ etcd (K8s) ─┐
            └─────────────────────────── │ /monitor/... │
                                         └──────────────┘
```

| Thành phần | Nhiệm vụ [PDF] | Lấy từ |
|---|---|---|
| **Monitor agent** | Thu thập dữ liệu localhost, gửi lên server qua **gRPC**, và nghe lệnh từ server qua **gRPC** | Lab 2 |
| | Đọc và cập nhật cấu hình **real-time từ etcd** | Lab 3 |
| | Chạy các **plugin** theo danh sách trong cấu hình | **Mới** |
| **gRPC server** | Làm **broker**: nhận dữ liệu từ agent rồi đẩy vào **Kafka**, và ngược lại lấy lệnh từ Kafka rồi chuyển xuống đúng agent | Lab 2 + Lab 1 |
| **Analysis application** | Đọc dữ liệu từ Kafka, **in ra stdout**. Gửi **lệnh** vào Kafka (lệnh giả, "dummy", là đủ) | **Mới** (dùng Kafka Lab 1) |
| **Kafka, etcd** | Chạy trên Kubernetes | Lab 1, Lab 3 |

**[PDF]** Cấu hình (Listing 2), thêm trường `plugins` so với Lab 3:
```json
{
  "interval": 5,
  "metrics": ["cpu", "memory", "disk read", "disk write", "net in", "net out"],
  "plugins": ["<PLUGIN_MODULE>.<PLUGIN_CLASS>"]
}
```

PDF chấm điểm **theo chức năng và độ hoàn thiện**, nên làm chắc phần bắt buộc trước, rồi mới thêm plugin.

---

## 2. Thứ tự làm

| Bước | Việc | Xong khi |
|---|---|---|
| 1 | Hạ tầng: cluster, Kafka, etcd (mục 3) | `kubectl get pods -n kafka` và `-n etcd` đều Running |
| 2 | Chạy ví dụ plugin của PDF (mục 4) | In `initialized`, 3 lần `running... Hello!`, `finalized` |
| 3 | Đưa plugin vào agent, đọc danh sách từ etcd (mục 5) | Sửa `plugins` trong etcd, agent nạp hoặc bỏ plugin **không cần restart** |
| 4 | Viết plugin lọc trùng và vài plugin khác (mục 6) | Dữ liệu không đổi thì không gửi |
| 5 | gRPC server đẩy dữ liệu vào Kafka (mục 7.2) | `kafka-console-consumer` thấy dữ liệu của agent |
| 6 | Analysis app đọc Kafka, in stdout (mục 8) | App in dữ liệu của mọi agent |
| 7 | Lệnh: analysis app → Kafka → server → agent (mục 7.3, 8) | Agent thực thi lệnh do analysis app gửi, kết quả quay về |
| 8 | Chạy đủ hệ thống, đóng gói nộp (mục 9, 11) | Danh sách kiểm tra mục 9 đạt hết |

Nếu Lab 2 và Lab 3 đã xong thì bước 5–7 chủ yếu là **thay chỗ nhập lệnh bằng bàn phím ở server bằng Kafka**.

---

## 3. Hạ tầng

### 3.1 Cluster và etcd

Như Lab 3, xem `../lab3/instruction.md` mục 3–5. ⚠️ **[Đã thử]** Ngày 2026-12-01 cluster không truy cập được vì IP master đã đổi, nên phải dựng lại trước.

### 3.2 Kafka

Như Lab 1, xem `../lab1/instruction.md` mục 5 (manifest ở `../lab1/Kafka/kafka.yaml`, 2 broker; hoặc `kafka-3.yaml`, 3 broker).

**[Gợi ý]** Tạo topic cho lab này:

| Topic | Ai ghi → ai đọc | Nội dung |
|---|---|---|
| `monitor-data` | gRPC server → analysis app | Mỗi bản ghi `(time, hostname, metric, value)` |
| `monitor-cmd` | analysis app → gRPC server | `{"id", "hostname", "command"}` |
| `monitor-result` (tùy chọn) | gRPC server → analysis app | Kết quả lệnh của agent |

PDF ghi "and vice versa", nên cho kết quả lệnh quay về Kafka thì vòng điều khiển trọn vẹn.

```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh \
  --create --bootstrap-server localhost:9092 --topic monitor-data --partitions 2 --replication-factor 2
# tương tự cho monitor-cmd, monitor-result
```

Kiểm tra nhanh mà không cần code:
```bash
# xem dữ liệu đang chảy vào monitor-data
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-console-consumer.sh \
  --bootstrap-server localhost:9092 --topic monitor-data
# gửi tay một lệnh vào monitor-cmd
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-console-producer.sh \
  --bootstrap-server localhost:9092 --topic monitor-cmd
```

### 3.3 Ai chạy ở đâu

| Tiến trình | Kết nối tới | Nên chạy ở |
|---|---|---|
| gRPC server | Kafka (IP pod) + agent (cổng 50051) | **Master Fedora** (có route tới IP pod) |
| Analysis app | Chỉ Kafka | Master Fedora |
| Agent | gRPC server + etcd | Mỗi máy một agent. Máy ngoài cluster cần NodePort cho etcd (`../lab3/instruction.md` mục 5) |

**Agent không kết nối Kafka.** Chỉ gRPC server và analysis app cần Kafka, nên chuyện "Kafka chỉ truy cập được từ trong cluster" của Lab 1 không còn là vấn đề, miễn là hai tiến trình đó chạy trên master. Nhớ thêm `/etc/hosts` cho `kafka-0`, `kafka-1` (và `etcd-0`) trên master.

### 3.4 Môi trường Python

**[Đã thử]** Trên Fedora, venv Python 3.10 cài được đủ bộ cùng lúc:
```bash
/usr/bin/python3.10 -m venv venv
source venv/bin/activate
pip install "protobuf==3.20.3" "grpcio==1.48.2" "grpcio-tools==1.48.2" "etcd3==0.12.0" confluent_kafka
python -c "import grpc, etcd3, confluent_kafka; print('ok')"
```
(Lúc thử, `confluent_kafka` cài bản 2.16.2.) Nên ghi các bản này vào `requirements.txt` để nộp. Agent không cần `confluent_kafka`, nhưng cài chung một file cho đơn giản.

---

## 4. Kiến trúc plugin: ví dụ của PDF

### 4.1 Khái niệm

**[PDF]** Yêu cầu hệ thống thay đổi liên tục, nên phần mềm phải **thêm tính năng mới mà không phải dừng hệ thống**. Plugin là cách làm việc đó: định nghĩa một **lớp trừu tượng** (interface) chung, mỗi plugin là một lớp con, và chương trình chính nạp plugin **lúc chạy** theo tên.

| Phương thức | Nhiệm vụ [PDF] |
|---|---|
| `initialize()` | Nạp cấu hình, cấp phát tài nguyên. **Nên có tham số mặc định** |
| `run()` | Logic chính của plugin |
| `finalize()` | Dọn dẹp: giải phóng tài nguyên, thống kê, đóng kết nối |

### 4.2 Chạy thử

**[PDF]** Cấu trúc thư mục:
```
plugin_demo/
├── main.py          # PluginManager
├── base.py          # BasePlugin (ABC)
└── plugin/
    └── hello.py     # HelloPlugin
```
Chép `base.py`, `hello.py` (trang 1) và `main.py` (trang 2). Chạy `python main.py` **từ thư mục `plugin_demo/`** (vì `hello.py` có dòng `from base import BasePlugin`).

**Kết quả đúng:** `[HelloPlugin] initialized`, 3 dòng `[HelloPlugin] running... Hello!`, rồi `[HelloPlugin] finalized`.

### 4.3 Cách nạp plugin theo tên

**[PDF]** `"plugin.hello.HelloPlugin"` được tách tại dấu chấm cuối: module `plugin.hello` và class `HelloPlugin`. `importlib.import_module("plugin.hello")` nạp file `plugin/hello.py`, rồi `getattr(module, "HelloPlugin")` lấy class, rồi tạo đối tượng.

Nên thêm vào trình quản lý plugin của PDF:
- **Bắt lỗi** `ImportError`, `AttributeError` khi tên plugin sai: in cảnh báo và bỏ qua, đừng để agent chết.
- **Kiểm tra** `issubclass(plugin_cls, BasePlugin)` để không nạp nhầm class bất kỳ.
- Một plugin bị lỗi trong `run()` thì **bỏ qua plugin đó**, các plugin khác và việc gửi dữ liệu vẫn chạy.

---

## 5. Đưa plugin vào agent

### 5.1 Plugin làm gì trong agent

PDF để `run()` không có tham số. Trong agent, plugin cần **nhìn thấy dữ liệu** thì mới có ích. **[Gợi ý]** Cho plugin đứng **giữa Collect Module và RPC Module** như một chuỗi bộ lọc:

```text
mỗi chu kỳ:
    records = collect(metrics trong config)     # Collect Module
    for plugin in plugins (theo thứ tự trong config):
        records = plugin.run(records)           # Plugin Module: sửa, lọc, thêm, hoặc bỏ hết
    gửi records còn lại qua gRPC                # RPC Module
```

PDF ghi `run()` "có thể nhận thêm cấu hình qua tham số", nên thêm tham số `records` vẫn đúng tinh thần PDF. `initialize()` có thể nhận phần cấu hình riêng của plugin (mục 5.3).

### 5.2 Cập nhật danh sách plugin real-time

**[PDF]** Danh sách plugin cần chạy nằm trong cấu hình và phải được cập nhật động qua etcd. Cấu hình vẫn ở key `/monitor/config/<HOSTNAME>` của Lab 3.

Khi callback watch nhận cấu hình mới có `plugins` khác cũ:
1. Plugin có trong danh sách cũ, không có trong danh sách mới: gọi `finalize()` rồi bỏ.
2. Plugin mới: nạp, gọi `initialize()`, thêm vào.
3. Plugin giữ nguyên: giữ nguyên đối tượng (để không mất trạng thái, ví dụ giá trị đã gửi lần trước của plugin lọc trùng).
4. Thứ tự chạy theo thứ tự trong danh sách mới.

Những điểm cần chú ý:
- **Đồng bộ:** danh sách plugin bị thread watch sửa trong lúc thread metric đang duyệt. Dùng lock như cấu hình ở Lab 3, hoặc tạo danh sách mới rồi **thay cả danh sách** một lần.
- **Không gọi `finalize()` trong lúc plugin đó đang `run()`** ở thread khác.
- **Thêm file plugin mới khi agent đang chạy** thì `import_module` nạp được bình thường. Nhưng **sửa file của plugin đã nạp** thì Python vẫn dùng bản cũ trong bộ nhớ (`sys.modules`). Muốn nạp lại phải dùng `importlib.reload(module)`. Với demo, thêm plugin mới là đủ thấy "không có downtime".
- **Tương thích ngược:** config của Lab 3 (không có `plugins`) vẫn chạy được, nghĩa là không có plugin nào.
- **An toàn:** cấu hình trong etcd quyết định code nào được nạp. Chỉ nạp module trong thư mục `plugin/`, ví dụ kiểm tra tên bắt đầu bằng `plugin.`.

### 5.3 Cấu hình riêng của từng plugin (tùy chọn)

PDF yêu cầu plugin có tham số mặc định. **[Gợi ý]** Định dạng mở rộng mà vẫn tương thích ngược:
```json
{
  "interval": 5,
  "metrics": ["cpu", "memory"],
  "plugins": ["plugin.dedup.DedupPlugin", "plugin.threshold.ThresholdPlugin"],
  "plugin_config": { "plugin.threshold.ThresholdPlugin": { "cpu": 80 } }
}
```
Thiếu `plugin_config` thì plugin dùng mặc định.

---

## 6. Viết plugin

### 6.1 Plugin bắt buộc nên có: lọc trùng

**[PDF]** Ví dụ điển hình: agent **không gửi dữ liệu nếu giống hệt lần gửi trước**, để tiết kiệm băng thông.

**[Gợi ý]** `plugin/dedup.py`:
- Lưu giá trị đã gửi gần nhất của **từng metric** (dict `metric -> value`).
- `run(records)`: chỉ giữ bản ghi có giá trị khác giá trị đã lưu, rồi cập nhật dict.
- `initialize()`: xóa dict. `finalize()`: in thống kê, ví dụ "đã bỏ 37/120 bản ghi".

Cần nghĩ trước:
- **Bằng nhau nghĩa là gì với số thực?** CPU gần như không bao giờ lặp lại chính xác, nên plugin gần như không lọc được gì. Có thể so theo **ngưỡng** (`abs(new - old) < 0.5`) hoặc làm tròn trước khi so. `disk read`, `net in` của máy rảnh thường là `0.0` liên tục, nên rất dễ thấy plugin hoạt động khi demo.
- **Nếu bỏ hết, server có nghĩ agent đã chết không?** Không, vì heartbeat đi qua etcd (Lab 3), tách khỏi dữ liệu. Đây là câu trả lời hay khi demo.
- Có thể thêm "dù trùng, cứ N chu kỳ vẫn gửi một lần" để phía analysis không bị thiếu dữ liệu quá lâu.

### 6.2 Gợi ý plugin khác (để tăng điểm "độ hoàn thiện")

| Plugin | Làm gì | Dễ demo vì |
|---|---|---|
| `LoggerPlugin` | In mọi bản ghi ra stdout, không sửa gì | Thấy ngay plugin được nạp hay bỏ |
| `ThresholdPlugin` | Gắn cờ cảnh báo khi vượt ngưỡng (ví dụ CPU > 80) | Chạy `stress` hoặc vòng lặp vô hạn để CPU tăng |
| `RoundPlugin` | Làm tròn giá trị 2 chữ số | Kết hợp với lọc trùng để lọc được nhiều hơn |
| `AveragePlugin` | Gửi trung bình của k lần đo thay vì từng lần | Ít dữ liệu hơn, đường mượt hơn |
| `HelloPlugin` | Ví dụ của PDF | Chứng minh dùng đúng cơ chế của PDF |

Thứ tự plugin có ý nghĩa: `Round` trước `Dedup` sẽ lọc được nhiều hơn `Dedup` trước `Round`. Thay đổi thứ tự trong etcd là một demo thú vị.

---

## 7. gRPC server làm broker

### 7.1 Vai trò

**[PDF]** gRPC server không còn tự in dữ liệu hay tự nhận lệnh từ bàn phím. Nó **chuyển tiếp**:

| Chiều | Từ | Đến |
|---|---|---|
| Dữ liệu | `ReportMetric` (gRPC) | Kafka `monitor-data` |
| Lệnh | Kafka `monitor-cmd` | Stream `CommandStream` (gRPC) của đúng agent |
| Kết quả lệnh | Stream `CommandStream` (gRPC) | Kafka `monitor-result` |

### 7.2 Dữ liệu: gRPC → Kafka

**[Gợi ý]**
- Một `Producer` dùng chung cho cả server (`confluent_kafka.Producer` dùng được từ nhiều thread).
- Trong `ReportMetric`: chuyển bản ghi sang JSON, `producer.produce("monitor-data", key=hostname, value=json)`, rồi `producer.poll(0)`. **Dùng hostname làm key** để mọi bản ghi của một agent vào cùng partition, giữ đúng thứ tự.
- **Đừng gọi `producer.flush()` trong mỗi request**: flush chờ Kafka xác nhận, làm chậm mọi agent. Chỉ flush khi tắt server.
- Kafka tạm không truy cập được: `produce` báo lỗi `BufferError` khi hàng đợi đầy. Bắt lỗi, in cảnh báo, và vẫn trả `Ack` cho agent.

### 7.3 Lệnh: Kafka → gRPC

**[Gợi ý]**
- Một **thread riêng** trong server chạy `Consumer` đọc `monitor-cmd` (vòng `poll(1.0)` giống `../lab1/Kafka/consumer.py`).
- Mỗi lệnh có `hostname`: tìm `Queue` của agent đó trong `clients` (cấu trúc của Lab 2 mục 8.2) rồi `put` lệnh vào. Hostname không có thì gửi lỗi vào `monitor-result`.
- `group.id` riêng cho server, `auto.offset.reset = latest`. Nếu dùng `earliest` thì mỗi lần khởi động lại, server sẽ **chạy lại mọi lệnh cũ** trên agent.
- Có thể cho `hostname = "*"` nghĩa là gửi tới mọi agent.

---

## 8. Analysis application

**[PDF]** Đọc dữ liệu từ Kafka và in ra stdout. Gửi lệnh vào Kafka, lệnh giả là đủ.

**[Gợi ý]** Một chương trình, hai việc chạy song song:
- **Thread đọc:** `Consumer` đọc `monitor-data` (và `monitor-result` nếu có), in mỗi bản ghi một dòng, ví dụ `[12:00:05] fedora  cpu  12.5`. Có thể thêm chút "phân tích" như CPU trung bình mỗi host, nhưng PDF chỉ yêu cầu in.
- **Luồng chính:** đọc từ bàn phím `<hostname> <lệnh>` và `produce` vào `monitor-cmd`.
- **[Gợi ý]** Thêm "phân tích tự động": khi CPU của một host vượt ngưỡng, app **tự gửi** lệnh (ví dụ `uptime` hoặc `ps aux --sort=-%cpu | head -5`) tới host đó. Như vậy vòng "phân tích → điều khiển" khép kín, và đúng tên "analysis application".

Lệnh giả (dummy) gợi ý: `echo hello`, `hostname`, `uptime`, `date`. Nếu agent dùng whitelist từ Lab 2 thì chọn lệnh trong whitelist.

---

## 9. Danh sách kiểm tra chức năng

Hạ tầng:
- [ ] Kafka và etcd chạy trên Kubernetes
- [ ] Có đủ topic, xem bằng `kafka-topics.sh --list`

Agent:
- [ ] n agent (n = số thành viên), mỗi agent một máy
- [ ] Thu thập metric từ localhost và gửi qua gRPC
- [ ] Nhận lệnh qua gRPC bidirectional streaming, thực thi, trả kết quả
- [ ] Đọc cấu hình từ etcd lúc khởi động, cập nhật real-time khi key đổi
- [ ] Đổi `interval`, `metrics` có hiệu lực ngay
- [ ] Đổi `plugins`: nạp plugin mới, gọi `finalize()` plugin bị bỏ, **không restart**
- [ ] Tên plugin sai hoặc plugin lỗi không làm agent chết
- [ ] Plugin lọc trùng giảm được số bản ghi gửi đi (in thống kê)
- [ ] Heartbeat etcd của Lab 3 vẫn chạy (không bắt buộc ở Lab 4 nhưng nên giữ)

gRPC server:
- [ ] Dữ liệu từ mọi agent vào được Kafka `monitor-data`
- [ ] Lệnh từ Kafka `monitor-cmd` đến **đúng** agent
- [ ] Kết quả lệnh quay về Kafka (nếu làm `monitor-result`)
- [ ] Khởi động lại server không chạy lại lệnh cũ

Analysis app:
- [ ] In dữ liệu của mọi agent ra stdout
- [ ] Gửi lệnh vào Kafka, agent nhận và thực thi
- [ ] Tắt app rồi bật lại vẫn đọc tiếp được

Toàn hệ thống:
- [ ] Một agent chết, các phần khác vẫn chạy
- [ ] Đã đóng gói file nộp (mục 11)

---

## 10. Cấu trúc thư mục gợi ý

```
lab/lab4/
├── Distributed_System_Lab_4.pdf
├── instruction.md
├── submission.md
├── README.md                # cách chạy, để nộp kèm (mục 11)
├── requirements.txt
├── k8s/
│   ├── kafka.yaml           # từ Lab 1
│   ├── etcd.yaml            # từ Lab 3
│   └── etcd-nodeport.yaml   # nếu dùng
├── configs/                 # các file JSON cấu hình mẫu để put vào etcd
│   ├── default.json
│   └── with-plugins.json
├── proto/
│   └── monitor.proto
├── agent/
│   ├── agent.py             # main: ghép 3 module
│   ├── collect.py           # Collect Module (metrics Lab 2)
│   ├── rpc.py               # RPC Module (gRPC client Lab 2)
│   ├── config_store.py      # etcd watch + lock (Lab 3)
│   ├── plugin_manager.py    # Plugin Module
│   ├── base.py              # BasePlugin
│   └── plugin/
│       ├── hello.py
│       ├── dedup.py
│       └── ...
├── server/
│   └── server.py            # gRPC server + Kafka producer/consumer
└── analysis/
    └── analysis.py
```

Các file `_pb2.py` sinh tự động cần có ở cả `agent/` và `server/` (hoặc đặt chung và thêm vào `PYTHONPATH`).

---

## 11. Đóng gói nộp

**[PDF]** Mỗi nhóm nộp **một** file nén chứa **mọi file cấu hình và source code**, tên `<StudentID1>_<StudentID2>.zip`.

**[Gợi ý]**
```bash
cd ~/Project/DS/lab
zip -r <StudentID1>_<StudentID2>.zip lab4 \
  -x 'lab4/venv/*' '*/__pycache__/*' '*.pyc' 'lab4/*.pdf' 'lab4/*.zip'
unzip -l <StudentID1>_<StudentID2>.zip       # kiểm tra lại nội dung
```
- Không đưa `venv/` và `__pycache__/` vào (nặng, và không chạy được trên máy khác).
- Nên kèm `README.md` ngắn: thứ tự chạy, lệnh chạy từng thành phần, tham số. Người chấm đọc code sẽ dễ hơn.
- Các file `instruction.md`, `submission.md` này là ghi chú cá nhân, có thể bỏ ra khỏi file zip.

---

## 12. Bảng lỗi nhanh

| Triệu chứng | Kiểm tra |
|---|---|
| Lỗi hạ tầng (cluster, etcd, `protobuf`) | Xem bảng lỗi `../lab3/instruction.md` mục 12 |
| Lỗi gRPC, iostat, ifstat | Xem bảng lỗi `../lab2/instruction.md` mục 11 |
| `ModuleNotFoundError: base` khi nạp plugin | Chạy agent từ sai thư mục. Chạy từ thư mục chứa `base.py`, hoặc đổi thành import tuyệt đối |
| `ModuleNotFoundError: plugin.xxx` | Sai tên trong config, hoặc file chưa có trên **máy agent đó** (mỗi máy cần có đủ thư mục `plugin/`) |
| Sửa code plugin nhưng agent vẫn chạy bản cũ | Module đã nằm trong `sys.modules` (mục 5.2) |
| `TypeError: Can't instantiate abstract class` | Plugin thiếu một trong 3 phương thức |
| Server: `Failed to resolve 'kafka-0:9092'` | Thiếu `/etc/hosts` trên máy server, hoặc IP pod đổi |
| Analysis app không in gì | Sai topic, hoặc `auto.offset.reset=latest` mà chưa có dữ liệu mới. Kiểm tra bằng `kafka-console-consumer` (mục 3.2) |
| Lệnh chạy lại mỗi lần khởi động server | Consumer lệnh dùng `earliest`, hoặc mỗi lần đổi `group.id` (mục 7.3) |
| Lệnh đến server nhưng không tới agent | Sai hostname, hoặc agent chưa mở `CommandStream` |
| Agent rất chậm khi Kafka hỏng | Server đang `flush()` trong `ReportMetric` (mục 7.2) |
| Plugin lọc trùng không lọc được gì | So số thực chính xác (mục 6.1) |
