# LAB 2 – gRPC + LINUX MONITORING: HƯỚNG DẪN TỰ THỰC HIỆN

Dựa theo `Distributed_System__Lab_2.pdf`. Yêu cầu nộp và demo xem ở `submission.md`.

Trong file này:
- **[PDF]** là nội dung PDF yêu cầu hoặc cung cấp.
- **[Gợi ý]** là cách làm đề xuất, PDF không bắt buộc. Nhóm có thể làm khác. Các đoạn này **chưa được chạy thử**, chỉ dùng để định hướng.
- **[Đã thử]** là điều đã kiểm tra thực tế trên máy Fedora của bạn.

---

## 1. Lab này yêu cầu gì

**[PDF]** Viết một công cụ giám sát đơn giản, gồm:

| Thành phần | Nhiệm vụ |
|---|---|
| **N client** (N = số thành viên nhóm) | Định kỳ gửi dữ liệu giám sát lên server, nhận lệnh từ server và thực thi |
| **1 server** | Thu thập dữ liệu từ các client, gửi lệnh điều khiển xuống client |

Hai ràng buộc của PDF:
1. Dữ liệu giám sát có cấu trúc **`(time, hostname, metric, value)`**.
2. Lệnh từ server phải được đẩy theo sự kiện (event-driven) bằng **gRPC bidirectional streaming**, theo prototype:

```protobuf
// bidirectional streaming protoype
service MyService {
    rpc CommandStream (stream CommandResponse) returns (stream CommandRequest);
}
```

Lab này **không dùng** Kubernetes hay Kafka của Lab 1. Chỉ cần vài máy Linux kết nối được với nhau qua mạng.

```
 client A ── metric (định kỳ) ───────▶ ┌────────┐
 client A ◀── CommandRequest ───────── │        │
 client A ── CommandResponse ────────▶ │ server │
                                       │        │
 client B ── (tương tự) ─────────────▶ └────────┘
```

---

## 2. Thứ tự làm

| Bước | Việc | Xong khi |
|---|---|---|
| 1 | Cài môi trường (mục 3) | `import grpc` chạy được trên mọi máy |
| 2 | Chạy ví dụ `hello` của PDF (mục 4) | Client in cả unary và stream |
| 3 | Thử lệnh giám sát trên từng máy (mục 5) | Mỗi lệnh in ra đúng một con số |
| 4 | Viết `.proto` và sinh code (mục 6) | Có file `_pb2.py` và `_pb2_grpc.py` |
| 5 | Client gửi metric, server in ra (mục 7) | Server nhận metric của 1 client |
| 6 | Thêm `CommandStream` (mục 8) | Server ra lệnh, client chạy và trả kết quả |
| 7 | Chạy N client trên nhiều máy (mục 9) | Mọi client hoạt động đồng thời |

Nên làm xong từng bước rồi mới sang bước sau, vì lỗi của gRPC và lỗi lệnh Linux rất dễ lẫn vào nhau.

---

## 3. Cài môi trường

### 3.1 Python và gRPC

**[PDF]** Trong virtual environment, cài đúng các phiên bản:
```bash
pip install "protobuf==3.20.3" "grpcio==1.48.2" "grpcio-tools==1.48.2"
```

⚠️ **[Đã thử] Bản này không cài được trên Python mới.** `grpcio==1.48.2` chỉ có sẵn bản build (wheel) đến Python 3.10.

| Python | Kết quả | Máy liên quan |
|---|---|---|
| 3.14 | **Lỗi** khi build `grpcio` (`No module named 'pkg_resources'`) | `python3` mặc định của Fedora |
| 3.11, 3.12 | Không có wheel trên PyPI (chưa thử build từ source) | 3.12 là mặc định của Ubuntu 24.04 |
| 3.10 | **Cài được** | Fedora có sẵn `/usr/bin/python3.10` |

Vì vậy, trên Fedora hãy tạo venv riêng bằng Python 3.10. Đừng dùng lại venv `dissys` của Lab 1:
```bash
cd ~/Project/DS/lab/lab2
/usr/bin/python3.10 -m venv venv
source venv/bin/activate
pip install "protobuf==3.20.3" "grpcio==1.48.2" "grpcio-tools==1.48.2"
python -c "import grpc; print(grpc.__version__)"     # mong đợi: 1.48.2
```

Trên máy worker Ubuntu 24.04, kiểm tra `python3 --version` trước. Nếu là 3.12, có hai hướng (**chưa thử** cả hai):
- Cài thêm Python 3.10 bằng `uv`, `pyenv` hoặc `conda`, rồi làm như trên. Hướng này bám sát PDF nhất.
- Dùng bản `grpcio` mới hơn trên máy đó. PDF ghim phiên bản "để tương thích với các bài sau", nên nên hỏi thầy trước khi chọn hướng này.

Nếu các máy dùng phiên bản khác nhau, hãy **sinh code `_pb2` riêng trên từng máy**, không copy từ máy khác. Thêm `venv/` vào `.gitignore` nếu định commit.

### 3.2 Công cụ Linux

`iostat` nằm trong gói `sysstat`, `ifstat` cần cài riêng:
```bash
sudo apt install sysstat ifstat      # Ubuntu
sudo dnf install sysstat ifstat      # Fedora
```

⚠️ **[Đã thử] Trên Fedora**, `/usr/bin/ifstat` hiện tại là công cụ của gói `iproute`. Nó không nhận option `-i` nên lệnh của PDF sẽ báo `invalid option -- 'i'`. Gói `ifstat` của Fedora chứa file chạy tên **`ifstat-ifstat`**, nên sau khi cài hãy thử lệnh đó. Phần này chưa chạy thử được đến cùng, xem thêm mục 5.3.

### 3.3 Tìm tên card mạng

Lệnh đo mạng cần tên interface, và tên này khác nhau giữa các máy:
```bash
ip -br link
```
Máy Fedora của bạn dùng `wlp3s0` (Wi-Fi). Máy ảo thường có tên kiểu `ens33`. Vì vậy **đừng ghi cứng tên card trong code**, hãy truyền qua tham số dòng lệnh.

---

## 4. Làm quen gRPC bằng ví dụ của PDF

### 4.1 Khái niệm

- **RPC:** gọi hàm trên máy khác như gọi hàm cục bộ, không phải tự xử lý socket và serialization.
- **File `.proto`:** "hợp đồng" giữa client và server, gồm `service` (các hàm gọi được) và `message` (dữ liệu trao đổi). Mỗi field có một số thứ tự (tag) dùng để nhận diện trong dạng nhị phân.
- **Stub:** đối tượng ở client, gọi method của nó là gọi sang server.
- **Servicer:** class ở server, nơi bạn viết logic của từng RPC.

| Kiểu RPC | Khai báo | Hành vi | Trong lab |
|---|---|---|---|
| Unary | `rpc F (Req) returns (Res)` | 1 yêu cầu, 1 phản hồi | Ví dụ PDF |
| Server streaming | `rpc F (Req) returns (stream Res)` | 1 yêu cầu, nhiều phản hồi | Ví dụ PDF |
| **Bidirectional** | `rpc F (stream Req) returns (stream Res)` | Hai bên gửi độc lập | **Bắt buộc cho lệnh** |

### 4.2 Chạy thử

1. Tạo `hello.proto` theo trang 2 của PDF (service `Greeter`, package `tutorial`).
2. Sinh code. **[PDF]** Lệnh chung, thay `<FILE_NAME>` bằng `hello`:
   ```bash
   python3 -m grpc_tools.protoc -I . --python_out=. --grpc_python_out=. <FILE_NAME>.proto
   ```
   Lệnh này tạo hai file:
   - `hello_pb2.py`: các class message, lo serialize và deserialize.
   - `hello_pb2_grpc.py`: stub cho client và servicer cho server.
3. Chép `server.py` và `client.py` từ trang 3 của PDF.
4. Mở hai terminal: một chạy `python server.py`, một chạy `python client.py`.

**Kết quả đúng:** `Unary response: Hello, Binh!`, sau đó là 5 dòng `Stream item: [i] Hi Binh from stream`.

### 4.3 Thử qua hai máy

**[PDF]** Đổi `localhost` trong client thành IP của máy chạy server. **Cổng 50051 phải mở** trên máy server:
```bash
ss -ltn | grep 50051                 # trên server: có đang lắng nghe không
sudo firewall-cmd --add-port=50051/tcp   # Fedora, nếu firewalld đang bật
sudo ufw allow 50051/tcp                 # Ubuntu, nếu ufw đang bật
nc -zv <IP_SERVER> 50051             # trên client: có kết nối được không
```

Chạy được qua hai máy ở bước này thì phần mạng đã ổn. Các lỗi về sau gần như chắc chắn nằm ở code.

---

## 5. Thu thập số liệu Linux

**[PDF]** Linux xem "mọi thứ là file", kernel xuất dữ liệu qua `/proc` và `/sys`. Các lệnh dưới đây đọc những dữ liệu đó.

| Metric | Đơn vị | Lệnh [PDF] |
|---|---|---|
| Bộ nhớ đang dùng | % | `free \| awk '/^Mem:/ { printf("%.2f\n", $3/$2 * 100) }'` |
| CPU trung bình | % | `top -bn1 \| grep "Cpu(s)" \| awk '{print 100 - $8}'` |
| Disk read | KB/s | `iostat -d -k 1 2 \| awk 'NR>7 {read+=$3} END {print read}'` |
| Disk write | KB/s | `iostat -d -k 1 2 \| awk 'NR>7 {write+=$4} END {print write}'` |
| Network in | KB/s | `ifstat -i <INF_NAME> 1 1 \| awk 'NR>2 {print $1}'` |
| Network out | KB/s | `ifstat -i <INF_NAME> 1 1 \| awk 'NR>2 {print $2}'` |

### 5.1 Gọi lệnh từ Python

**[PDF]**
```python
import subprocess

command = "ps aux | grep python"
result = subprocess.run(command, shell=True, capture_output=True, text=True)
print(result.stdout)
```
Kết quả là chuỗi, cần `.strip()` rồi đổi sang `float`. Nên viết một hàm dùng chung và xử lý trường hợp output rỗng (lệnh lỗi hoặc thiếu công cụ) để client không bị crash.

### 5.2 Vì sao có `2` trong `iostat -d -k 1 2`

`iostat` in hai báo cáo: báo cáo đầu là **trung bình từ lúc khởi động**, báo cáo thứ hai mới là **số liệu 1 giây vừa qua**. `NR>7` nhằm bỏ báo cáo đầu.

Output thực tế trên máy bạn (1 ổ đĩa):
```
1  Linux 7.2.13-200.fc44.x86_64 (fedora) ...
2
3  Device   tps   kB_read/s   kB_wrtn/s   ...
4  nvme0n1  91.57   1472.61     1058.34   ...     ← báo cáo 1
5
6
7  Device   tps   kB_read/s   kB_wrtn/s   ...
8  nvme0n1  29.00      0.00      296.00   ...     ← báo cáo 2, số cần lấy
```

⚠️ `NR>7` phụ thuộc số thiết bị. Suy từ định dạng trên, máy có **từ 5 thiết bị trở lên** (kể cả các `loop` của snap trên Ubuntu) sẽ bị cộng lẫn dòng của báo cáo đầu, làm số liệu sai. Cách kiểm tra trên máy worker: chạy `iostat -d -k 1 2 | cat -n` rồi đếm dòng. Nếu bị, hãy đếm số dòng `Device` thay vì dùng số dòng cố định:
```bash
iostat -d -k 1 2 | awk '/^Device/{n++; next} n==2 && NF {read+=$3} END {print read+0}'
```
(**[Gợi ý]** Lệnh này chưa chạy thử. Hãy so với output thô trước khi dùng. Muốn lấy write thì đổi `$3` thành `$4`.)

### 5.3 Các lưu ý khác

- **Cột CPU:** `$8` là giá trị `id` (idle) với định dạng `%Cpu(s):  1.4 us,  1.4 sy,  0.0 ni, 97.0 id, ...`. **[Đã thử]** đúng trên Fedora. Khi `us` đạt 100.0, số có thể dính vào dấu `:` làm lệch cột, nên kiểm tra giá trị nằm trong khoảng 0–100 trước khi gửi.
- **`ifstat` trên Fedora:** nếu `ifstat-ifstat` không dùng được, có thể đọc `/sys/class/net/<INF>/statistics/rx_bytes` và `tx_bytes` hai lần cách nhau 1 giây, rồi lấy hiệu chia 1024. Cách này không cần cài thêm và đúng tinh thần "everything is a file" của PDF.
- **Thời gian thu thập:** `iostat` và `ifstat` mỗi lệnh mất khoảng 1 giây. Chạy tuần tự cả 6 lệnh mất khoảng 4–5 giây, nên chu kỳ gửi cần lớn hơn (ví dụ 5–10 giây). Có thể gọi mỗi công cụ một lần và lấy cả hai cột cho nhanh.

---

## 6. Thiết kế file `.proto`

### 6.1 Điểm dễ nhầm: chiều của stream

Trong prototype của PDF:
```protobuf
rpc CommandStream (stream CommandResponse) returns (stream CommandRequest);
```
Tên có vẻ ngược, nhưng là đúng:

| Message | Ai gửi | Ý nghĩa |
|---|---|---|
| `CommandRequest` | **Server → Client** | "Hãy chạy lệnh này" |
| `CommandResponse` | **Client → Server** | "Đây là kết quả" |

Về mặt gRPC, **client luôn là bên mở kết nối**, kể cả khi server mới là bên ra lệnh. Client gọi `CommandStream` một lần rồi giữ stream đó, nên server có thể đẩy lệnh bất cứ lúc nào mà client không cần hỏi liên tục (polling). Đây chính là "event-driven" mà PDF yêu cầu.

Hệ quả là server **chỉ ra lệnh được cho client đã kết nối**, và server cần biết stream nào thuộc máy nào.

### 6.2 Các quyết định cần chốt

| Câu hỏi | [Gợi ý] |
|---|---|
| Gửi metric bằng RPC nào? | PDF không quy định. Dùng unary `ReportMetric` là đơn giản nhất. Client streaming cũng được |
| Server nhận ra client bằng cách nào? | Tin nhắn đầu tiên của client trên stream là `CommandResponse` chỉ chứa `hostname`. Hoặc gửi qua gRPC metadata |
| Kiểu của `time`? | `int64` epoch hoặc `string` ISO-8601. Đồng hồ các máy có thể lệch nhau |
| Tên metric? | Thống nhất trước, ví dụ `cpu`, `memory`, `disk_read`, `disk_write`, `net_in`, `net_out` |
| "Lệnh điều khiển" là gì? | PDF không định nghĩa. Ví dụ: chạy lệnh shell, đổi chu kỳ gửi, tạm dừng hoặc tiếp tục gửi |

### 6.3 Khung `.proto`

**[Gợi ý]** Tự điều chỉnh theo thiết kế của nhóm:
```protobuf
syntax = "proto3";
package monitor;

service Monitor {
  rpc ReportMetric (Metric) returns (Ack);
  rpc CommandStream (stream CommandResponse) returns (stream CommandRequest);
}

message Metric {            // đúng cấu trúc PDF yêu cầu
  int64  time = 1;
  string hostname = 2;
  string metric = 3;
  double value = 4;
}

message Ack { bool ok = 1; }

message CommandRequest {    // server → client
  string id = 1;            // để ghép kết quả với lệnh
  string command = 2;
}

message CommandResponse {   // client → server
  string id = 1;
  string hostname = 2;
  int32  exit_code = 3;
  string output = 4;
}
```

Sinh code: `python3 -m grpc_tools.protoc -I . --python_out=. --grpc_python_out=. monitor.proto`. **Mỗi lần sửa `.proto` đều phải sinh lại trên tất cả các máy.**

---

## 7. Gửi metric định kỳ

**Client**, lặp theo chu kỳ:
1. Lấy `hostname` bằng `socket.gethostname()`.
2. Chạy các lệnh ở mục 5 để lấy số liệu.
3. Gửi mỗi metric thành một bản ghi `(time, hostname, metric, value)`.
4. Bọc lời gọi trong `try/except grpc.RpcError` để server tắt thì client không chết.

**Server:**
1. Trong `ReportMetric`, in hoặc lưu bản ghi nhận được, rồi trả `Ack`.
2. **Có khóa (lock) khi ghi vào cấu trúc dùng chung**, vì gRPC Python xử lý request trên nhiều thread.

**Kiểm tra:** server in đều đặn các dòng kiểu `time | hostname | cpu | 12.5`. So với `top` trên client để chắc số liệu hợp lý.

---

## 8. Bidirectional streaming: gửi lệnh từ server

Đây là phần khó nhất và PDF yêu cầu tự tìm hiểu. Tài liệu nên đọc: gRPC Python Basics tutorial, phần *bidirectional streaming RPC* (https://grpc.io/docs/languages/python/basics/).

### 8.1 Trong Python, stream trông như thế nào

- **Phía server:** handler nhận `request_iterator` (đọc message từ client) và `yield` message gửi cho client. Handler còn chạy thì stream còn sống.
- **Phía client:** truyền vào stub một generator (các message gửi đi) và nhận về một iterator (các message từ server).

Vấn đề là mỗi bên vừa phải **chờ đọc** vừa phải **gửi khi có việc**. Cách thường dùng là một **`queue.Queue`** kết hợp một **thread** đọc riêng.

### 8.2 Luồng xử lý

**[Gợi ý]** Mã giả, không phải code chạy được:

```text
SERVER
  clients = {}                     # hostname -> Queue, có lock bảo vệ

  CommandStream(request_iterator, context):
      đọc message đầu tiên -> lấy hostname
      q = Queue(); clients[hostname] = q
      chạy thread nền: for resp in request_iterator: in kết quả lệnh
      while context.is_active():
          lấy lệnh từ q (có timeout để còn kiểm tra is_active)
          yield lệnh đó
      finally: xóa clients[hostname]

  Thread nhập lệnh (operator):
      đọc từ stdin: "<hostname> <lệnh>"
      clients[hostname].put(CommandRequest(...))

CLIENT
  results = Queue()
  generator gửi đi: yield message đầu chứa hostname, rồi yield từ results
  thread metric: vòng lặp ở mục 7
  luồng chính: for cmd in stub.CommandStream(generator):
      chạy lệnh bằng subprocess, đưa kết quả vào results
```

### 8.3 Những lỗi dễ gặp

| Lỗi | Nguyên nhân và cách tránh |
|---|---|
| Client thứ N bị treo, không có phản hồi | Mỗi stream chiếm **một thread của server suốt thời gian sống**. `max_workers` trong `ThreadPoolExecutor` phải lớn hơn hẳn số client, vì còn phải chừa thread cho `ReportMetric` |
| Stream chết sau vài giây với `DEADLINE_EXCEEDED` | Do chép `timeout=3.0` từ ví dụ PDF. **Không đặt timeout** cho `CommandStream`. Lời gọi `ReportMetric` thì vẫn nên có |
| Có lệnh nhưng server không gửi đi | Handler bị kẹt khi chờ đọc `request_iterator`. Việc đọc phải nằm ở thread riêng |
| Metric ngừng gửi khi đang chạy lệnh lâu | Lệnh chạy trong luồng nhận và chặn luồng đó. Metric phải ở thread riêng, hoặc chạy lệnh ở thread riêng |
| Client treo vì lệnh không kết thúc (như `top`) | Đặt `timeout=` cho `subprocess.run` và bắt `TimeoutExpired`. Trả lỗi về server thay vì im lặng |
| Server báo gửi được nhưng client đã mất kết nối | Dọn client khỏi `clients` khi stream kết thúc (`finally`). Báo lỗi nếu hostname không tồn tại |
| Client không tự nối lại khi server khởi động lại | Bọc stream trong vòng lặp `while True` với `except grpc.RpcError`, chờ vài giây rồi nối lại |

### 8.4 An toàn

Cho server chạy lệnh shell tùy ý trên client (`shell=True`) qua `insecure_channel` nghĩa là **ai kết nối được tới cổng đó đều có thể điều khiển máy**, đặc biệt nếu client chạy bằng root. Với lab:
- Chỉ chạy trong mạng LAN của nhóm và tắt sau khi xong.
- Không chạy client bằng `sudo`.
- [Gợi ý] Dùng danh sách lệnh được phép (whitelist). Khi demo, đây cũng là điểm dễ gây ấn tượng.

---

## 9. Chạy với đủ N client

**[PDF]** Số client bằng số thành viên nhóm. PDF không ghi rõ mỗi client phải ở một máy riêng, nhưng nên chạy trên máy thật khác nhau để `hostname` và số liệu thực sự khác nhau.

Nên cho client nhận tham số dòng lệnh thay vì ghi cứng, ví dụ:
```bash
python server.py --port 50051
python client.py --server <IP_SERVER>:50051 --interface wlp3s0 --interval 5
```

Danh sách kiểm tra chức năng:
- [ ] Server nhận metric từ **tất cả** client cùng lúc, phân biệt được theo hostname
- [ ] Mỗi bản ghi có đủ `(time, hostname, metric, value)`
- [ ] Có đủ 6 metric: CPU, memory, disk read, disk write, network in, network out
- [ ] Giá trị metric thay đổi khi tạo tải, ví dụ tải file để net tăng
- [ ] Server gửi lệnh tới **đúng một** client được chọn
- [ ] Lệnh đến ngay, không phải đợi chu kỳ metric tiếp theo
- [ ] Kết quả lệnh quay về server
- [ ] Metric vẫn chạy trong lúc client đang thực thi lệnh
- [ ] Tắt một client thì server và các client khác vẫn chạy bình thường
- [ ] Lệnh sai hoặc lệnh lỗi không làm client crash

---

## 10. Cấu trúc thư mục gợi ý

```
lab/lab2/
├── Distributed_System__Lab_2.pdf
├── instruction.md
├── submission.md
├── requirements.txt       # 3 phiên bản ghim của PDF
├── monitor.proto
├── monitor_pb2.py         # sinh tự động, đừng sửa tay
├── monitor_pb2_grpc.py    # sinh tự động, đừng sửa tay
├── server.py
├── client.py
└── metrics.py             # các hàm chạy lệnh ở mục 5
```

---

## 11. Bảng lỗi nhanh

| Triệu chứng | Kiểm tra |
|---|---|
| `Failed to build 'grpcio'` | Đang dùng Python mới, xem mục 3.1. Kiểm tra `python --version` trong venv |
| `ModuleNotFoundError: grpc` | Chưa `source venv/bin/activate` |
| `No module named 'monitor_pb2'` | Chưa sinh code, hoặc chạy sai thư mục |
| `UNAVAILABLE` / `failed to connect` | Server chưa chạy, sai IP, hoặc firewall. Dùng `ss` và `nc` ở mục 4.3 |
| `UNIMPLEMENTED` | Quên đăng ký servicer, hoặc server và client dùng `.proto` khác nhau |
| `invalid option -- 'i'` khi chạy `ifstat` | Đang gọi `ifstat` của `iproute`, xem mục 3.2 |
| `iostat: command not found` | Chưa cài `sysstat` |
| `could not convert string to float` | Output lệnh rỗng hoặc có nhiều dòng. Chạy thử lệnh đó trong terminal của máy đó |
| Disk I/O cao bất thường | Lẫn báo cáo đầu của `iostat`, xem mục 5.2 |
