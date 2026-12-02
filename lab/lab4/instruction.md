# LAB 4 – PLUGIN ARCHITECTURE + TÍCH HỢP TẤT CẢ CÁC LAB

Dựa theo `Distributed_System_Lab_4.pdf`. Các bước chạy nhanh xem `../ROADMAP.md` bước 2–3 và 5. Demo và nộp bài xem `submission.md`. Tóm tắt nộp kèm: `README.md`.

**[Đã thử]** Toàn bộ hệ thống đã chạy ngày 2026-12-02 với Kafka và etcd 3.6.0 trong podman thay cho Kubernetes: 2 agent, gRPC server, analysis app.
- Dữ liệu đi agent → gRPC → Kafka → analysis.
- Lệnh đi analysis → Kafka → server → đúng agent, kết quả quay lại Kafka.
- Lệnh tới host không tồn tại thì trả lỗi.
- Bật/tắt plugin bằng etcd lúc đang chạy: DedupPlugin bỏ 17% bản ghi, lên 50% khi chạy sau RoundPlugin.
- Plugin sai tên và `os.system` bị từ chối, agent vẫn chạy.
- Server mới khởi động không mất lệnh, và bỏ lệnh cũ hơn 60 giây.

Phần deploy lên Kubernetes (`k8s/*.sh`) **chưa chạy thử** vì cluster đang hỏng. Các script đã qua kiểm tra cú pháp.

---

## 1. PDF yêu cầu gì

```
 Monitor Agent ──data──▶ gRPC server ──▶ Kafka ──▶ Analysis app (in stdout)
 (Collect/Plugin/RPC) ◀──cmd── gRPC server ◀── Kafka ◀── Analysis app (gửi lệnh)
        ▲
        └── etcd: cấu hình real-time
```
- Agent thu thập dữ liệu localhost, gửi lên server và nghe lệnh, **đều qua gRPC**.
- Agent đọc và cập nhật cấu hình real-time từ **etcd**, theo định dạng Listing 2 (có `plugins`).
- **Plugin** (PDF khuyến khích), ví dụ không gửi dữ liệu trùng lần trước để tiết kiệm băng thông.
- gRPC server làm **broker**: dữ liệu vào Kafka, lệnh từ Kafka xuống agent.
- Analysis app đọc Kafka và **in stdout**, đồng thời **gửi lệnh vào Kafka**. Lệnh giả (dummy) là đủ.
- Chấm theo **chức năng và độ hoàn thiện**. Nộp `<StudentID1>_<StudentID2>.zip`.

## 2. Code đã có

| File | Thành phần (Figure 1) |
|---|---|
| `agent/agent.py` | Monitor Agent: **RPC Module**, ghép các module, heartbeat |
| `agent/collect.py` | **Collect Module** (= `metrics.py` của Lab 2) |
| `agent/plugin_manager.py`, `agent/base.py` | **Plugin Module** |
| `agent/plugin/hello.py` | Ví dụ của PDF |
| `agent/plugin/dedup.py` | Lọc dữ liệu trùng (ví dụ trong PDF), có `tolerance`, `max_skip` |
| `agent/plugin/round.py` | Làm tròn. Đặt trước Dedup thì lọc được nhiều hơn |
| `agent/plugin/threshold.py` | Vượt ngưỡng: in cảnh báo và thêm bản ghi `alert <metric>` đi tới analysis app |
| `agent/plugin/logger.py` | In mọi bản ghi đi qua |
| `agent/config_store.py`, `agent/rwlock.py`, `agent/heartbeat.py` | Từ Lab 3. Cấu hình có thêm `plugins`, `plugin_config` |
| `server/server.py` | gRPC server / Kafka broker |
| `analysis/analysis.py` | Analysis app. Tự gửi lệnh chẩn đoán khi CPU vượt ngưỡng |
| `tools/etcd_config.py` | `put`/`get`/`del`/`list` cấu hình trong etcd, không cần `kubectl exec` |
| `configs/` | `default.json`, `dedup.json`, `all-plugins.json`, `bad-plugin.json`, `pdf-lab3.json` |
| `k8s/` | `kafka.yaml` (Lab 1), `etcd.yaml`, `etcd-nodeport.yaml`, `master-rebuild.sh`, `worker-rebuild.sh`, `deploy.sh`, `update-hosts.sh`, `check.sh` |
| `plugin_demo/` | Ví dụ plugin nguyên bản của PDF: `cd plugin_demo && python main.py` |
| `make_zip.sh` | Tạo file nộp |

## 3. Chạy

```bash
cd ~/Project/DS/lab/lab4 && source ../venv/bin/activate
# master
python server/server.py   --kafka kafka-0:9092,kafka-1:9092 [--quiet] [--cmd-max-age 60]
python analysis/analysis.py --kafka kafka-0:9092,kafka-1:9092 [--cpu-alert 80 --alert-cmd uptime] [--quiet]
# mỗi máy
python agent/agent.py --server <IP_MASTER>:50051 --etcd <IP_MASTER>:32379 [--hostname tên] [--ttl 10]
# đổi cấu hình
python tools/etcd_config.py --etcd <IP_MASTER>:32379 put <host|*> configs/<file>.json
python tools/etcd_config.py --etcd <IP_MASTER>:32379 list
```

Lệnh gõ trong analysis app: `<host> <lệnh>`, `* <lệnh>`, `summary` (bảng giá trị mới nhất), `help`.

Xem dữ liệu đi qua Kafka mà không cần code:
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-console-consumer.sh \
  --bootstrap-server localhost:9092 --topic monitor-data
```

**Ai chạy ở đâu:** server và analysis app cần Kafka, nên chạy trên **master**. Master có route tới IP pod, và `/etc/hosts` do `k8s/update-hosts.sh` ghi. Agent **không cần Kafka**, chỉ cần `IP_MASTER:50051` (gRPC) và `IP_MASTER:32379` (etcd), nên chạy được trên mọi máy.

---

## 4. Giải thích (để trả lời thầy)

### 4.1 Plugin architecture

- **Mục đích:** thêm tính năng **mà không dừng hệ thống**. Lớp trừu tượng `BasePlugin` (ABC) là interface chung gồm `initialize(config=None)`, `run(records)`, `finalize()`. Thiếu một phương thức thì không tạo được đối tượng (`TypeError: Can't instantiate abstract class`).
- **Nạp theo tên:** `"plugin.dedup.DedupPlugin"` được tách tại dấu chấm cuối. `importlib.import_module("plugin.dedup")`, rồi `getattr(module, "DedupPlugin")`, rồi tạo đối tượng và gọi `initialize`.
- **Vị trí trong agent:** `records = collect()`, sau đó `for p in plugins: records = p.run(records)`, rồi gửi. `run` trả về list mới, list rỗng nghĩa là không gửi gì, `None` nghĩa là giữ nguyên. PDF để `run()` không tham số và ghi "có thể truyền thêm qua tham số", nên thêm `records` vẫn đúng tinh thần PDF.

### 4.2 Đổi plugin lúc đang chạy (`PluginManager.sync`)

Cấu hình đổi thì callback watch etcd gọi `sync(plugins, plugin_config)`:

| Plugin | Xử lý |
|---|---|
| Bị bỏ khỏi danh sách | `finalize()` (Dedup in thống kê "đã bỏ x/y bản ghi") |
| Mới | Nạp, gọi `initialize()` |
| Giữ nguyên, cấu hình riêng không đổi | **Giữ nguyên đối tượng**, không mất trạng thái (ví dụ giá trị đã gửi của Dedup) |
| Giữ nguyên, cấu hình riêng đổi | `finalize()` rồi khởi tạo lại |

- **Đồng bộ:** `sync` (thread watch) và `run` (thread metric) dùng chung một lock, nên không bao giờ `finalize()` một plugin đang `run()`.
- **Code mới:** thêm file plugin mới lúc agent đang chạy thì nạp được ngay. Module đã nạp thì Python giữ trong `sys.modules`. Code gọi `importlib.reload` mỗi khi nạp lại, nên sửa file → bỏ plugin khỏi config → thêm lại là chạy code mới.
- **An toàn:** cấu hình etcd quyết định code nào được nạp vào agent. Code chỉ nạp module trong `plugin.*`, và class phải kế thừa `BasePlugin`, nên `os.system` bị từ chối. Tên sai hay lỗi trong `run()` chỉ bỏ qua plugin đó.
- **Tương thích ngược:** config Lab 3 (không có `plugins`) chạy với 0 plugin. `plugin_config` là tùy chọn.

### 4.3 Plugin lọc trùng (`plugin/dedup.py`)

- Nhớ giá trị đã gửi gần nhất **của từng metric**. Trùng thì bỏ.
- Số thực hiếm khi bằng nhau tuyệt đối. `tolerance` coi chênh lệch nhỏ là trùng. Kết hợp `RoundPlugin` trước Dedup cũng có tác dụng tương tự. `disk read` và `net in` của máy rảnh thường là `0` liên tục, nên luôn bị lọc, dễ thấy khi demo.
- `max_skip`: dù trùng, bỏ quá N lần liên tiếp thì vẫn gửi 1 lần, để phía sau không thiếu dữ liệu quá lâu.
- **Lọc hết dữ liệu, server có nghĩ agent chết không?** Không. Sức sống đi qua **heartbeat etcd**, tách khỏi dữ liệu.

### 4.4 gRPC server làm broker (`server/server.py`)

| Chiều | Từ → Đến |
|---|---|
| Dữ liệu | `ReportMetrics` → Kafka `monitor-data`, **key = hostname** |
| Lệnh | Kafka `monitor-cmd` → `CommandStream` của đúng agent |
| Kết quả | `CommandResponse` → Kafka `monitor-result` |

- **Key = hostname:** mọi bản ghi của một agent vào cùng partition, nên **giữ thứ tự**, và các host chia đều giữa các partition.
- Producer dùng chung, **không `flush()` trong mỗi request** (flush chờ Kafka xác nhận, làm chậm mọi agent). Một thread `poll()` xử lý callback. Kafka chết thì agent vẫn được trả `Ack`, server chỉ in lỗi.
- Consumer lệnh ở thread riêng, `group.id=grpc-broker`.
  - `auto.offset.reset=earliest`: lần đầu vào group không mất lệnh trong lúc chờ được gán partition. **[Đã thử]** Với `latest`, lệnh gửi trong vài giây đầu bị mất.
  - `--cmd-max-age 60`: bỏ lệnh cũ hơn 60 giây, để khởi động lại không chạy lại lệnh cũ.
  - Khởi động lại server thì đọc tiếp từ offset đã commit.
- Lệnh tới host không kết nối: trả lỗi vào `monitor-result`. `hostname = "*"` nghĩa là mọi agent.

### 4.5 Analysis app (`analysis/analysis.py`)

- Một thread consume `monitor-data` và `monitor-result`, in ra stdout. Luồng chính đọc bàn phím rồi produce vào `monitor-cmd`.
- **Phân tích tự động** (`--cpu-alert 80`): CPU của host vượt ngưỡng thì tự gửi `--alert-cmd` tới host đó, tối đa 1 lần mỗi `--alert-cooldown` giây. Vòng "phân tích → điều khiển" khép kín.
- Vì sao có Kafka ở giữa: analysis app không cần biết agent ở đâu và không phải giữ kết nối gRPC. Có thể chạy nhiều app phân tích cùng đọc. App tắt thì dữ liệu vẫn nằm trong Kafka để đọc sau (`--from-beginning`).

---

## 5. Danh sách kiểm tra (theo cách chấm "functionality and completeness")

- [ ] Kafka và etcd Running trên K8s. Có 3 topic
- [ ] n agent trên các máy khác nhau, analysis app thấy dữ liệu của mọi agent
- [ ] `kafka-console-consumer` thấy dữ liệu trong `monitor-data`
- [ ] Lệnh từ analysis app tới đúng 1 agent, `*` tới mọi agent, kết quả quay về analysis app
- [ ] Lệnh tới host không có thì trả lỗi
- [ ] Đổi `interval`, `metrics` trong etcd: có hiệu lực ngay
- [ ] `dedup.json`: số bản ghi gửi đi giảm, log `[DedupPlugin] bỏ x/y`
- [ ] `all-plugins.json`: 4 plugin cùng chạy. Hạ ngưỡng `cpu` để thấy `alert cpu` ở analysis app
- [ ] `bad-plugin.json`: cảnh báo, agent vẫn chạy
- [ ] Bỏ plugin: `finalize()` in thống kê
- [ ] Thêm **file plugin mới** lúc đang chạy rồi thêm vào config: nạp ngay
- [ ] `--cpu-alert`: analysis tự gửi lệnh khi CPU cao (tạo tải bằng `yes > /dev/null`)
- [ ] Tắt 1 agent: các phần khác vẫn chạy. Tắt rồi bật lại server: agent tự nối lại
- [ ] `bash make_zip.sh <MSSV1> <MSSV2>`, giải nén ra thư mục khác chạy thử được

## 6. Bảng lỗi nhanh

| Triệu chứng | Kiểm tra |
|---|---|
| Server/analysis in `Connect to ... kafka-0 ... failed` | Chưa có hoặc sai `/etc/hosts`: `bash k8s/update-hosts.sh`. Pod Kafka chưa Running |
| Analysis không in gì | Agent chưa gửi, sai topic, hoặc app chạy sau khi dữ liệu đã gửi (mặc định chỉ đọc dữ liệu mới) |
| Lệnh không tới agent | Sai hostname (xem log `[+] agent ... connected` của server), hoặc lệnh cũ hơn `--cmd-max-age` |
| `KHÔNG nạp được plugin.x.Y: ModuleNotFoundError` | Sai tên, hoặc file chưa có trên **máy agent đó** |
| `chỉ được nạp plugin trong 'plugin.*'` | Đúng như thiết kế (an toàn) |
| Sửa code plugin nhưng vẫn chạy bản cũ | Bỏ plugin khỏi config rồi thêm lại (để `reload`) |
| Lỗi gRPC, etcd, Python | Bảng lỗi của `../lab2/instruction.md` và `../lab3/instruction.md` |
