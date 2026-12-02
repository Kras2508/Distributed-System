# Lab 4 – Monitoring tool (gRPC + etcd + Kafka + plugin)

```
Monitor Agent (mỗi máy)                 gRPC server (master)            Kafka (K8s)          Analysis app
 Collect -> Plugin -> RPC  --data-->    ReportMetrics  --produce-->   monitor-data   -->   in stdout
                           <--cmd---    CommandStream  <--consume--   monitor-cmd    <--   gửi lệnh
                           --result->                  --produce-->   monitor-result -->   in kết quả
        ^
        | watch /monitor/config/<HOSTNAME>, heartbeat /monitor/heartbeat/<HOSTNAME>
     etcd (K8s, NodePort 32379)
```

## Thư mục

| Đường dẫn | Nội dung |
|---|---|
| `proto/monitor.proto` | `Metric (time, hostname, metric, value)`, `ReportMetrics`, `CommandStream` (bidirectional) |
| `agent/agent.py` | Monitor agent: RPC Module + ghép các module |
| `agent/collect.py` | Collect Module: cpu, memory, disk read/write, net in/out |
| `agent/plugin_manager.py`, `agent/base.py` | Plugin Module: nạp/gỡ plugin lúc chạy theo cấu hình etcd |
| `agent/plugin/` | `HelloPlugin`, `DedupPlugin`, `RoundPlugin`, `ThresholdPlugin`, `LoggerPlugin` |
| `agent/config_store.py`, `agent/rwlock.py` | Cấu hình real-time từ etcd, có reader-writer lock |
| `agent/heartbeat.py` | Heartbeat bằng etcd lease |
| `server/server.py` | gRPC server làm broker với Kafka |
| `analysis/analysis.py` | Đọc dữ liệu từ Kafka, gửi lệnh vào Kafka, tự gửi lệnh khi CPU cao |
| `tools/etcd_config.py` | Ghi/đọc cấu hình agent trong etcd |
| `configs/*.json` | Cấu hình mẫu (định dạng Listing 2 của PDF) |
| `k8s/` | Manifest Kafka, etcd, NodePort và script dựng cluster / deploy |
| `plugin_demo/` | Ví dụ plugin nguyên bản của PDF |

## Chạy

Yêu cầu: Python 3.10, `pip install -r requirements.txt`, rồi `bash gen_proto.sh`.

```bash
# 1. Hạ tầng (trên master, cluster đã chạy)
bash k8s/deploy.sh

# 2. gRPC server và analysis app (trên master)
python server/server.py --kafka kafka-0:9092,kafka-1:9092
python analysis/analysis.py --kafka kafka-0:9092,kafka-1:9092 --cpu-alert 80

# 3. Agent (mỗi máy)
python agent/agent.py --server <IP_MASTER>:50051 --etcd <IP_MASTER>:32379

# 4. Đổi cấu hình / plugin lúc đang chạy
python tools/etcd_config.py --etcd <IP_MASTER>:32379 put <HOSTNAME> configs/dedup.json
```

Trong analysis app gõ `<hostname> <lệnh>` (ví dụ `fedora uptime`, `* hostname`) để gửi lệnh qua Kafka.

## Cấu hình

```json
{
  "interval": 5,
  "metrics": ["cpu", "memory", "disk read", "disk write", "net in", "net out"],
  "plugins": ["plugin.dedup.DedupPlugin"],
  "plugin_config": { "plugin.dedup.DedupPlugin": { "tolerance": 1.0 } }
}
```

Tương thích ngược: thiếu trường thì dùng mặc định, trường lạ bỏ qua, JSON sai thì giữ cấu hình cũ.
`plugin_config` là tùy chọn. Chỉ nạp plugin trong package `plugin.`.

## Viết plugin mới

Tạo `agent/plugin/<tên>.py` với lớp kế thừa `BasePlugin` (`initialize(config=None)`,
`run(records)` trả về list bản ghi, `finalize()`), rồi thêm `"plugin.<tên>.<Lớp>"` vào
`plugins` trong etcd. Agent nạp ngay, không cần khởi động lại.
