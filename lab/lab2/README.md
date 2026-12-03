# Lab 2 – gRPC monitoring tool (N agent + 1 server)

```
agent (mỗi máy) ── ReportMetrics: (time, hostname, metric, value) mỗi 5s ──▶ server
agent ◀── CommandStream (bidirectional streaming): server đẩy lệnh, agent trả kết quả ──▶ server
```

## Thư mục

| File | Nội dung |
|---|---|
| `monitor.proto` | `Metric(time, hostname, metric, value)`, `ReportMetrics` (unary), `CommandStream` (bidi, đúng prototype PDF) |
| `metrics.py` | 6 metric: cpu, memory, disk read/write, net in/out (lệnh PDF: top, free, iostat, ifstat; dự phòng /proc, /sys) |
| `client.py` | Agent: thread gửi metric định kỳ + stream nhận lệnh, chạy lệnh ở thread riêng, tự nối lại |
| `server.py` | Server: in metric, quản lý stream theo hostname, nhập lệnh từ bàn phím |
| `hello/` | Ví dụ gRPC của PDF (unary + server streaming) |

## Chạy (Python 3.10)

```bash
pip install -r requirements.txt
bash gen_proto.sh                                  # sinh monitor_pb2*.py, hello/hello_pb2*.py

python server.py [--raw] [--quiet]                 # máy server
python client.py --server <IP_SERVER>:50051        # mỗi máy agent
```
Lệnh trên terminal server: `list`, `<hostname> <lệnh>`, `* <lệnh>` (mọi agent), `quit`.

Ví dụ PDF: `cd hello && python server.py`, rồi `python client.py [<IP_SERVER>]`.
