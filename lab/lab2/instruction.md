# LAB 2 – gRPC + LINUX MONITORING

Dựa theo `Distributed_System__Lab_2.pdf`. Các bước chạy nhanh xem `../ROADMAP.md` bước 0–1. Demo xem `submission.md`.

**[Đã thử]** Code trong thư mục này đã chạy trên Fedora ngày 2026-12-02: 1 server và 2 agent. Metric gửi đều, lệnh đến đúng agent, lệnh chạy lâu không chặn lệnh khác, lệnh lỗi không làm agent crash, server phát hiện agent ngắt kết nối.

---

## 1. PDF yêu cầu gì

- **N client** (N = số thành viên nhóm) định kỳ gửi dữ liệu giám sát `(time, hostname, metric, value)` lên **1 server**.
- Server gửi **lệnh điều khiển** xuống client theo sự kiện, bằng **gRPC bidirectional streaming**:
  `rpc CommandStream (stream CommandResponse) returns (stream CommandRequest);`
- Không cần Kubernetes hay Kafka.

## 2. Code đã có

| File | Làm gì | Yêu cầu PDF |
|---|---|---|
| `monitor.proto` | `Metric(time, hostname, metric, value)`, `ReportMetrics` (unary), `CommandStream` (bidi, đúng prototype PDF) | Cấu trúc dữ liệu, bidi streaming |
| `metrics.py` | 6 metric: cpu, memory, disk read/write, net in/out bằng lệnh của PDF, có dự phòng `/proc`, `/sys` | Thu thập dữ liệu Linux |
| `client.py` | Thread gửi metric định kỳ. Luồng chính mở `CommandStream`, chạy lệnh ở thread riêng, tự nối lại khi mất kết nối | Client |
| `server.py` | In metric, quản lý stream theo hostname, nhập lệnh từ bàn phím | Server |
| `gen_proto.sh` | Sinh `monitor_pb2.py`, `monitor_pb2_grpc.py` | |
| `requirements.txt` | 3 bản ghim của PDF | |

## 3. Chạy

```bash
cd ~/Project/DS/lab/lab2 && source ../venv/bin/activate
python server.py [--port 50051] [--raw]
python client.py --server <IP_SERVER>:50051 [--interval 5] [--hostname tên] [--interface wlp3s0]
```
- `--raw`: server in từng bản ghi `(time, hostname, metric, value)`, đúng dạng PDF. Mặc định server in mỗi batch một dòng cho dễ đọc.
- `--hostname`: giả lập nhiều máy trên một máy, dùng để thử.
- `--interface`: không cần truyền, mặc định lấy card của default route (`ip route show default`).

Lệnh gõ trên terminal của server:

| Lệnh | Tác dụng |
|---|---|
| `list` | Agent đang kết nối |
| `<hostname> <lệnh>` | Gửi lệnh shell tới 1 agent, ví dụ `fedora uptime` |
| `* <lệnh>` | Gửi tới mọi agent |
| `help`, `quit` | |

`python metrics.py` in thử 6 metric và thời gian thu thập (khoảng 1 giây).

---

## 4. Giải thích (để trả lời thầy)

### 4.1 gRPC

- **RPC:** gọi hàm trên máy khác như gọi hàm cục bộ. **`.proto`** là "hợp đồng" giữa client và server. Số tag (`= 1`) nhận diện field trong dạng nhị phân, nên đổi tên field không làm hỏng tương thích.
- `monitor_pb2.py` chứa các class message (serialize/deserialize). `monitor_pb2_grpc.py` chứa **Stub** (phía client) và **Servicer** (phía server). Hai file này sinh tự động, không sửa tay.

| Kiểu RPC | Trong lab |
|---|---|
| Unary `rpc F(Req) returns (Res)` | `ReportMetrics`: mỗi lần thu thập gửi 1 batch |
| Bidirectional `rpc F(stream A) returns (stream B)` | `CommandStream` |

### 4.2 Vì sao `CommandStream` có chiều "ngược"

| Message | Ai gửi | Ý nghĩa |
|---|---|---|
| `CommandRequest` | Server → client | "Hãy chạy lệnh này" |
| `CommandResponse` | Client → server | "Đây là kết quả" |

Với gRPC, **client luôn là bên mở kết nối**. Client mở `CommandStream` **một lần** rồi giữ nó, nên server đẩy lệnh xuống bất cứ lúc nào mà client không phải hỏi liên tục (polling). Đó là "event-driven". Hệ quả: server chỉ ra lệnh được cho client đang kết nối.

**Tin nhắn đầu tiên** client gửi trên stream là `CommandResponse` chỉ có `hostname`, để server biết stream này của máy nào (`server.py`, `CommandStream`).

### 4.3 Luồng xử lý trong code

**Server** (`server.py`):
- `AgentRegistry`: `hostname -> Queue`, có lock vì gRPC Python xử lý request trên nhiều thread.
- `CommandStream`: đọc tin đầu lấy hostname, tạo Queue. Một **thread riêng** đọc kết quả từ client. Vòng lặp chính lấy lệnh từ Queue và `yield` xuống client. Stream kết thúc thì xóa khỏi registry (`finally`).
- `max_workers=32`: mỗi stream chiếm 1 thread suốt thời gian sống, nên phải lớn hơn hẳn số client.

**Client** (`client.py`):
- Thread metric: thu thập, gửi, ngủ đến chu kỳ sau. `ReportMetrics` có `timeout=5`.
- Luồng chính: `stub.CommandStream(outgoing())`. `outgoing()` là generator, `yield` tin đầu rồi lấy kết quả từ một Queue. **Không đặt timeout** cho stream này.
- Mỗi lệnh chạy trong **thread riêng**, có `timeout` (mặc định 15 giây). Nhờ vậy `sleep 30` không chặn các lệnh khác, và lệnh treo như `top` không làm treo client.
- Mất kết nối thì thử lại sau 3 giây. Server khởi động lại thì client tự nối lại.

**Keepalive** (cả hai bên ping mỗi 10 giây): phát hiện bên kia mất mạng trong khoảng 15 giây, thay vì treo mãi. Server cũng phải cho phép ping dày như vậy, nếu không sẽ báo lỗi `too_many_pings`.

### 4.4 Thu thập metric (`metrics.py`)

| Metric | Lệnh PDF | Dự phòng | Ghi chú |
|---|---|---|---|
| memory | `free \| awk ...` | | |
| cpu | `top -bn1 \| grep "Cpu(s)" \| awk '{print 100 - $8}'` | `/proc/stat` (2 lần đo cách 0.5 giây) | `$8` là cột `id` (idle). Khi `us` = 100.0, cột bị lệch, nên giá trị ngoài 0–100 thì dùng dự phòng |
| disk read/write | `iostat -d -k 1 2` | `/proc/diskstats` | Xem bên dưới |
| net in/out | `ifstat -i <IF> 1 1` | `/sys/class/net/<IF>/statistics/{rx,tx}_bytes` | Xem bên dưới |

- **`iostat -d -k 1 2`:** báo cáo 1 là **trung bình từ lúc boot**, báo cáo 2 mới là **1 giây vừa qua**. PDF bỏ báo cáo 1 bằng `NR>7`, nhưng cách này sai khi máy có từ 5 thiết bị trở lên (ví dụ các `loop` của snap). Code **đếm tiêu đề `Device`** và chỉ lấy các dòng sau tiêu đề thứ 2, bỏ `loop`, `zram`, `dm-*`.
- **`ifstat` trên Fedora:** `/usr/bin/ifstat` là công cụ của `iproute`, không nhận `-i`. Bản thật tên là `ifstat-ifstat` (gói `ifstat`). Code thử `ifstat-ifstat`, rồi `ifstat`, rồi đọc `/sys`.
- **`LC_ALL=C`** khi chạy lệnh: máy để locale tiếng Việt sẽ in `97,0` thay vì `97.0`, làm lỗi khi đổi sang số.
- Disk và net mỗi loại mất khoảng 1 giây, nên **chạy song song**. Một lần thu thập mất khoảng 1 giây thay vì 2–3 giây.
- **[Đã thử]** Máy Fedora hiện **chưa cài `iostat`** (gói `sysstat`) và không có `ifstat-ifstat`, nên đang dùng `/proc` và `/sys`. Muốn demo đúng lệnh PDF: `sudo dnf install sysstat ifstat` (Fedora) hoặc `sudo apt install sysstat ifstat` (Ubuntu).
- "Everything is a file": kernel xuất số liệu qua `/proc` và `/sys`. Các lệnh trên thực chất cũng đọc từ đó.

### 4.5 Python 3.10

**[Đã thử]** `grpcio==1.48.2` chỉ có bản build tới Python 3.10. Python 3.14 của Fedora báo lỗi khi build. Python 3.12 (Ubuntu 24.04) không có bản cài sẵn. Vì vậy `../setup_venv.sh` dùng `python3.10`.

### 4.6 An toàn

Server chạy lệnh shell tùy ý trên client qua `insecure_channel`: **ai kết nối được tới cổng 50051 đều điều khiển được máy**. Với lab: chỉ chạy trong mạng hotspot của nhóm, **không chạy client bằng sudo**, tắt sau khi xong. Cách khắc phục nếu thầy hỏi: TLS (`secure_channel`), xác thực client, whitelist lệnh.

---

## 5. Danh sách kiểm tra

- [ ] Server nhận metric từ **tất cả** client, phân biệt theo hostname
- [ ] Có đủ 6 metric. Giá trị thay đổi khi tạo tải (tải file thì `net in` tăng, `yes > /dev/null` thì `cpu` tăng)
- [ ] `<host> <lệnh>` chỉ đến đúng 1 client. `* <lệnh>` đến mọi client
- [ ] Lệnh đến ngay, không phải đợi chu kỳ metric
- [ ] Lệnh lâu (`sleep 30; echo hi`) không chặn lệnh khác, và metric vẫn chạy
- [ ] Lệnh lỗi (`ls /khongco`) trả `exit=2`, client không crash
- [ ] Tắt 1 client: server báo `disconnected`, các client khác vẫn chạy
- [ ] Tắt rồi bật lại server: client tự nối lại

## 6. Bảng lỗi nhanh

| Triệu chứng | Kiểm tra |
|---|---|
| `ModuleNotFoundError: grpc` | Chưa `source ../venv/bin/activate` |
| `No module named 'monitor_pb2'` | Chưa chạy `bash gen_proto.sh` (hoặc `../setup_venv.sh`) |
| `Không mở được cổng 50051` | Một server khác đang chạy: `ss -ltnp \| grep 50051` rồi kill tiến trình đó |
| Client báo `UNAVAILABLE` liên tục | Server chưa chạy, sai IP, firewall. Thử `nc -zv <IP_SERVER> 50051` |
| `UNIMPLEMENTED` | Server và client dùng `.proto` khác nhau. Sinh lại code trên cả hai máy |
| Hai client cùng tên `ubuntu` đè nhau | Đặt hostname khác nhau, hoặc chạy với `--hostname` |
| Disk I/O cao bất thường | Kiểm tra `iostat -d -k 1 2 \| cat -n` |
