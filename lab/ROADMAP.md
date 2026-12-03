# LỘ TRÌNH: SETUP → CHẠY → DEMO CHO THẦY (LAB 1–4)

**Demo = chạy ra kết quả giống PDF, cộng với chứng minh các yêu cầu của phần Exercise.** File này viết cho đúng mục tiêu đó. Mỗi lab gồm:
- **Lệnh chạy**.
- **Kết quả mong muốn**: output thật đã chạy được ngày 2026-12-02 và 2026-12-03, hoặc output của chính ví dụ trong PDF.
- **Nói gì với thầy**.

Thấy output giống ở đây là đạt. Giải thích chi tiết để trả lời câu hỏi: `labX/instruction.md`. Câu hỏi có thể gặp: `labX/submission.md`.

Quy ước: 🟣 = **Fedora** (master), 🟠 = **VM Ubuntu worker**. Mọi terminal chạy Python phải activate venv trước: `source ~/Project/DS/lab/venv/bin/activate`.

| Lab | Nộp file | Demo | Thứ PDF cho sẵn để đối chiếu |
|---|---|---|---|
| 1 | Đã nộp (báo cáo + video) | Thầy bảo demo ngày cuối | Figure: `get nodes`, `get pods`, nginx, producer/consumer |
| 2 | Không | **Bắt buộc** | Output ví dụ `hello` (unary + stream) |
| 3 | Không | **Bắt buộc** | **Figure 1** `etcdctl member list`, output 3 ví dụ watch/heartbeat |
| 4 | **`<MSSV1>_<MSSV2>.zip`** | **Bắt buộc**, chấm theo chức năng | Output ví dụ plugin `HelloPlugin`, Figure 1 kiến trúc |

---

## 0. Chuẩn bị (làm 1 lần)

### 0.1 Python

```bash
cd ~/Project/DS/lab
bash setup_venv.sh                 # tạo lab/venv (Python 3.10), cài thư viện, sinh code gRPC
source venv/bin/activate
```
PDF Lab 2 ghim `grpcio==1.48.2`, bản này chỉ chạy tới Python 3.10. Worker thiếu python3.10 thì chạy dòng `deadsnakes` mà script in ra.

### 0.2 File `.env`: IP ghi một chỗ, hai máy dùng chung

`lab/.env` trên Fedora (mẫu: `.env.example`):
```bash
IP_FEDORA=10.174.17.188      # hostname -I trên Fedora
IP_WORKER=10.174.17.155      # hostname -I trên worker
WORKER_USER=qbao
HOST_FEDORA=                 # để TRỐNG: mọi chương trình dùng IP
HOST_WORKER=                 # để TRỐNG: tên "worker" trong /etc/hosts có thể còn IP cũ
```
- Mọi script và chương trình tự đọc file này: `master-rebuild.sh`, `worker-rebuild.sh`, `check.sh`, `sync.sh`, `client.py`, `agent.py`, `server.py` Lab 3, `etcd_config.py`. **Không phải gõ IP trong lệnh.**
- **`HOST_*` để trống.** Trên Fedora, tên `fedora` phân giải ra IPv6 `fe80::...`, dễ nối nhầm. Còn tên `worker` trỏ về IP cũ sau khi đổi mạng (đây là lý do `sync.sh` từng bị treo).

### 0.3 Đồng bộ code + `.env` sang worker

```bash
bash ~/Project/DS/lab/sync.sh       # 🟣, chép code VÀ .env sang qbao@IP_WORKER
```
Hai máy phải **cùng mạng**, và worker phải bật SSH (`sudo apt install -y openssh-server && sudo systemctl enable --now ssh`). Lần đầu: `ssh qbao@<IP_WORKER>` gõ `yes`. Nếu báo `REMOTE HOST IDENTIFICATION HAS CHANGED`, chạy `ssh-keygen -R <IP>`. Muốn khỏi gõ mật khẩu: `ssh-copy-id qbao@<IP_WORKER>`.

### 0.4 Hotspot: thực tế đã xảy ra

**[Đã thử]** Hotspot của nhóm **đổi dải IP mỗi lần bật lại**: Fedora đổi từ `10.186.147.188` sang `10.174.17.188`, chỉ giữ số cuối. Cluster gắn với IP, nên **mỗi lần đổi dải là phải dựng lại cluster** (mục 1, khoảng 20 phút vì image đã tải sẵn).

→ **Hôm demo: đến sớm, bật hotspot, rồi dựng cluster ngay tại lớp.** Từ lúc dựng tới lúc demo xong thì không tắt hotspot.

---

## 1. Lab 1: Kubernetes + Kafka

### 1.1 Dựng cluster (mỗi lần IP đổi)

```bash
# 🟣 sửa lab/.env (IP_FEDORA, IP_WORKER) rồi:
bash ~/Project/DS/lab/sync.sh
cd ~/Project/DS/lab/lab4
bash k8s/master-rebuild.sh                              # 🟣 in ra lệnh join ở cuối
bash k8s/worker-rebuild.sh "sudo kubeadm join ..."      # 🟠 dán lệnh join (trong ~/Project/DS/lab/lab4)
kubectl get nodes                                       # 🟣 chờ cả 2 Ready (2-3 phút)
bash k8s/deploy.sh                                      # 🟣 Kafka + etcd + nginx + topic + /etc/hosts
```
Các script chỉ tạo lại phần cài đặt Lab 1 bị thiếu (swap, sysctl, containerd...), nên không phải làm tay lại Lab 1. Pod CIDR là `10.244.0.0/16`, để tránh trùng với dải `192.168.x.x` của Wi-Fi.

### 1.2 Chạy và kết quả mong muốn

**(a) Cluster: PDF Figure 3, 4**
```bash
kubectl get nodes -o wide
kubectl get pods -A -o wide
```
Mong muốn:
```text
NAME     STATUS   ROLES           AGE   VERSION    INTERNAL-IP
fedora   Ready    control-plane   27m   v1.34.13   10.174.17.188
worker   Ready    <none>          32s   v1.34.13   10.174.17.155
```
Mọi pod `1/1 Running`: `calico-node` (2 cái), `coredns` (2), `etcd-fedora`, `kube-apiserver-fedora`, `kube-scheduler-fedora`, `kube-proxy` (2), `kafka-0`, `kafka-1`, `etcd-0`, `web-app` (2), `local-path-provisioner`.

**(b) Nginx: PDF Figure 5, 6, 7**
```bash
kubectl get svc web-app            # 80:30080/TCP
kubectl get pods -o wide           # 2 pod web-app, chia trên fedora và worker
```
Mở trình duyệt `http://<IP_FEDORA>:30080`, thấy trang **"Welcome to nginx!"**.

**(c) Kafka producer/consumer: PDF Figure 8**
```bash
cd ~/Project/DS/lab/lab1/Kafka
python consumer.py         # terminal 1
python producer.py         # terminal 2
```
Mong muốn, ở producer:
```text
Message delivered to lab-1 [0]
Message delivered to lab-1 [1]
...                              (10 dòng, partition [0]/[1] xen kẽ)
```
Ở consumer:
```text
Received message: Hello Kafka 0 from lab-1 [0] at offset 0
Received message: Hello Kafka 1 from lab-1 [1] at offset 0
...                              (đủ 10 message)
```
Lỗi `Failed to resolve 'kafka-0'` thì chạy `bash ~/Project/DS/lab/lab4/k8s/update-hosts.sh`.

**Nói với thầy:** 2 node (master và worker), nginx 2 replica truy cập qua NodePort, Kafka chạy dạng StatefulSet 2 broker dùng KRaft, producer gửi vào nhiều partition.

---

## 2. Lab 2: gRPC + giám sát Linux

Mọi terminal: `cd ~/Project/DS/lab/lab2 && source ../venv/bin/activate`

### 2.1 Ví dụ của PDF: chạy ra đúng output PDF

```bash
cd hello
python server.py                 # terminal 1
python client.py                 # terminal 2 (máy khác: python client.py <IP_FEDORA>)
```
Mong muốn **[Đã thử]**:
```text
gRPC server running on :50051                  <- server
Unary response: Hello, Binh!                   <- client: unary RPC
Stream item: [0] Hi Binh from stream           <- client: server streaming, cách nhau 0,3s
Stream item: [1] Hi Binh from stream
Stream item: [2] Hi Binh from stream
Stream item: [3] Hi Binh from stream
Stream item: [4] Hi Binh from stream
```
Tắt server `hello` (Ctrl+C) trước khi chạy phần 2.2, vì cả hai cùng dùng cổng 50051.

### 2.2 Bài tập: N client + 1 server, lệnh bằng bidirectional streaming

```bash
python server.py --raw                # 🟣  (--raw: in đúng dạng (time, hostname, metric, value))
python client.py                      # 🟣 và 🟠 (server lấy từ lab/.env)
```
Gõ vào terminal **server**: `list`, `worker uptime`, `* hostname`, `fedora ls /khongco`.

Mong muốn ở server **[Đã thử]**:
```text
14:56:01 [+] agent fedora connected (ipv4:...)
14:56:02 (1796198209, fedora, cpu, 2.2)
14:56:02 (1796198209, fedora, memory, 46.37)
...                                                       <- 6 metric mỗi máy, đều đặn mỗi 5s
list
14:56:10 agents: ['fedora', 'worker']
* hostname
14:56:47 [cmd] id=c5 -> fedora, worker: hostname
14:56:47 [result] fedora id=c5 exit=0
      fedora
14:56:47 [result] worker id=c5 exit=0
      worker
fedora ls /khongco
14:56:28 [result] fedora id=c4 exit=2
      ls: cannot access '/khongco': No such file or directory
```
Tắt agent 🟠 bằng Ctrl+C, server báo `[-] agent worker disconnected`, agent `fedora` vẫn chạy.

**Nói với thầy:** dữ liệu có cấu trúc `(time, hostname, metric, value)` (mở `monitor.proto`). `CommandStream` đúng prototype PDF: client mở stream một lần, server đẩy lệnh theo sự kiện, không polling. Lệnh lỗi thì client không crash.

---

## 3. Lab 3: etcd

Mọi terminal: `cd ~/Project/DS/lab/lab3 && source ../venv/bin/activate`

### 3.1 etcd trên Kubernetes: PDF Figure 1

```bash
kubectl exec -it etcd-0 -n etcd -- etcdctl member list -wtable
```
Mong muốn **[Đã thử]**, giống Figure 1 của PDF:
```text
+------------------+---------+--------+--------------------------------------------------------+--------------------------------------------------------+------------+
|        ID        | STATUS  |  NAME  |                       PEER ADDRS                       |                      CLIENT ADDRS                      | IS LEARNER |
+------------------+---------+--------+--------------------------------------------------------+--------------------------------------------------------+------------+
| d99476c3f17c2e91 | started | etcd-0 | http://etcd-0.etcd-service.etcd.svc.cluster.local:2380 | http://etcd-0.etcd-service.etcd.svc.cluster.local:2379 |      false |
+------------------+---------+--------+--------------------------------------------------------+--------------------------------------------------------+------------+
```

### 3.2 Ví dụ của PDF (tùy chọn, để đối chiếu)

```bash
set -a; . ../.env; set +a                       # nạp IP_FEDORA từ lab/.env
export ETCD_HOST=$IP_FEDORA ETCD_PORT=32379
python examples/monitor_heartbeats.py           # terminal 1
python examples/heartbeat.py                    # terminal 2, rồi Ctrl+C
```
Mong muốn, in đúng các dòng `print` trong code PDF:
```text
Lease created with TTL 5 seconds, ID: 7587899294433084167      <- heartbeat.py
Heartbeat sent                                                  <- mỗi 2,5s
[+] Node node-1 alive -> {"status": "alive", "ts": 1796...}     <- monitor_heartbeats.py
[-] Node node-1 dead (key removed)                              <- sau khi Ctrl+C heartbeat.py
```

### 3.3 Bài tập: heartbeat + cấu hình động + bảng sức khỏe

```bash
python server.py --quiet --table-interval 0     # 🟣
python client.py                                # 🟣 và 🟠
```
Gõ vào terminal **server** theo thứ tự:
```text
status
config worker {"interval": 3, "metrics": ["cpu", "memory"]}
status
config worker {"interval": "sai"
```
Mong muốn ở server **[Đã thử]**:
```text
15:02:26 [stream] agent worker connected (ipv4:10.186.147.155:32828)
15:02:26 [+] node worker ALIVE (heartbeat)
=================================================================================
HOST      STATUS  HB  DATA  INTV    cpu  memory  disk read  disk write  net in  net out
fedora    alive   1s    2s    10    3.1   48.4          0         520    4.75     4.81
worker    alive   1s    6s    10   17.1   31.4          0      126.73    1.26     1.34
=================================================================================
15:05:24 [config] worker: put {"interval": 3, "metrics": ["cpu", "memory"]}
```
Sau `config`, ở agent **worker**:
```text
15:05:24 [config] updated (watch): {"interval": 3, "metrics": ["cpu", "memory"]}
15:05:24 [metric] cấu hình đổi -> áp dụng ngay
15:05:25 [metric] (interval=3s) sent 2: cpu=22.5  memory=31.42
```
`status` lần 2: dòng worker có `INTV 3`, các cột disk/net hiện `-`. Sau `config ... "sai"`, agent in `cấu hình không hợp lệ (...), giữ cấu hình cũ`.

**Node chết**, trên 🟠 ở **terminal khác**:
```bash
kill -9 $(pgrep -f client.py)
```
Mong muốn ở server, khoảng **10 giây sau** (bằng TTL):
```text
15:16:52 [-] node worker DEAD (heartbeat key removed / lease expired)
```
Bật lại agent, server báo `[+] node worker ALIVE`. Tắt agent bằng **Ctrl+C**: agent in `lease revoked`, server báo `DEAD` **ngay**.

**Nói với thầy:** heartbeat là lease TTL, refresh mỗi TTL/2. `kill -9` thì phải chờ TTL, còn Ctrl+C thì agent revoke nên server biết ngay. Cấu hình đến qua etcd watch (không polling), có reader-writer lock (mở `rwlock.py`), tương thích ngược với định dạng PDF.

---

## 4. Lab 4: plugin + tích hợp tất cả

Mọi terminal: `cd ~/Project/DS/lab/lab4 && source ../venv/bin/activate`. **Tắt server Lab 2/3 trước** (cùng cổng 50051).

### 4.1 Ví dụ plugin của PDF

```bash
cd plugin_demo && python main.py && cd ..
```
Mong muốn **[Đã thử]**, đúng output PDF:
```text
[HelloPlugin] initialized
[HelloPlugin] running... Hello!
[HelloPlugin] running... Hello!
[HelloPlugin] running... Hello!
[HelloPlugin] finalized
```

### 4.2 Hệ thống đầy đủ theo Figure 1 của PDF

```bash
python server/server.py --kafka kafka-0:9092,kafka-1:9092 --quiet     # 🟣 T1: gRPC server (broker)
python analysis/analysis.py --kafka kafka-0:9092,kafka-1:9092         # 🟣 T2: analysis app, gõ lệnh ở đây
python agent/agent.py --quiet                                         # 🟣 T3 và 🟠 T4: agent
```
Mong muốn ở **T1**:
```text
15:27:10 [kafka] listening for commands on monitor-cmd
15:27:10 gRPC server listening on 0.0.0.0:50051, kafka=kafka-0:9092,kafka-1:9092
15:27:24 [+] agent worker connected (ipv4:10.186.147.155:59368)
```
Ở **T2** (dữ liệu đã đi qua Kafka, mỗi máy 1 dòng mỗi chu kỳ) **[Đã thử]**:
```text
15:42:09 [kafka] consuming monitor-data, monitor-result (group=analysis)
15:42:13 [data] fedora     cpu=4.5  memory=47.72  disk write=308  net in=4.55  net out=5.95
15:42:30 [data] worker     cpu=20  memory=46  disk read=0  disk write=144  net in=14  net out=17
```

**(a) Lệnh qua Kafka**: gõ vào T2 `worker uptime`, `* hostname`, `ghost ls`:
```text
15:44:47 [cmd] (manual) id=a154413-1 -> kafka:monitor-cmd worker: uptime
15:44:47 [result] worker id=a154413-1 exit=0
       15:44:47 up  6:25,  2 users,  load average: ...
15:44:47 [result] fedora id=a154413-2 exit=0
      fedora
15:44:47 [result] worker id=a154413-2 exit=0
      worker
[result] ghost id=... exit=-1
      agent 'ghost' không kết nối với gRPC server
```

**(b) Plugin bật/tắt bằng etcd, không restart agent.** Chạy ở terminal T5 trên 🟣:
```bash
python tools/etcd_config.py put worker configs/dedup.json
python tools/etcd_config.py put worker configs/all-plugins.json
python tools/etcd_config.py put worker configs/bad-plugin.json
python tools/etcd_config.py list
```
Mong muốn ở agent **worker** **[Đã thử]**:
```text
[config] updated (watch): {... "plugins": ["plugin.dedup.DedupPlugin"] ...}
[DedupPlugin] initialized (tolerance=0.0, max_skip=0)
[plugin] loaded plugin.dedup.DedupPlugin
[DedupPlugin] bỏ 2/6 bản ghi trùng (tổng đã bỏ 5/30)            <- dữ liệu trùng không gửi
...
[HelloPlugin] initialized / [RoundPlugin] ... / [ThresholdPlugin] ...   <- all-plugins.json
[plugin] KHÔNG nạp được plugin.khongco.NoPlugin: ModuleNotFoundError ...   <- bad-plugin.json
[plugin] KHÔNG nạp được os.system: ValueError: chỉ được nạp plugin trong 'plugin.*'
[DedupPlugin] finalized: đã bỏ 9/18 bản ghi (50%)
```
Ở T2: dòng `[data] worker` thiếu các cột bị lọc, số được làm tròn, và có `[ALERT] worker alert cpu=68` khi CPU vượt ngưỡng của ThresholdPlugin.

**(c) Dữ liệu nằm trong Kafka thật**:
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-console-consumer.sh \
  --bootstrap-server localhost:9092 --topic monitor-data
```
Mong muốn: các dòng JSON `{"time": ..., "hostname": "worker", "metric": "cpu", "value": 20.0}`.

**Nói với thầy:** agent gồm Collect, Plugin và RPC module. gRPC server chỉ là broker giữa agent và Kafka. Analysis app đọc dữ liệu và gửi lệnh qua Kafka. Plugin nạp và gỡ lúc đang chạy theo cấu hình etcd (`importlib`, `BasePlugin`), plugin lọc trùng giảm băng thông.

### 4.3 Nộp bài

```bash
cd ~/Project/DS/lab && bash lab4/make_zip.sh <MSSV1> <MSSV2>     # tạo lab/<MSSV1>_<MSSV2>.zip
```

---

## 5. Hôm demo

### 5.1 Thứ tự (khoảng 15 phút)

| # | Lab | Cho thầy xem | Mục |
|---|---|---|---|
| 1 | 1 | `get nodes`, `get pods -A`, nginx trên trình duyệt, producer/consumer | 1.2 |
| 2 | 2 | `hello` (output giống PDF), rồi server + 2 agent, `* hostname`, lệnh lỗi | 2.1, 2.2 |
| 3 | 3 | `member list` (Figure 1), `status`, `config` đổi interval, `kill -9` thấy DEAD | 3.1, 3.3 |
| 4 | 4 | `plugin_demo`, hệ thống 4 terminal, lệnh qua Kafka, bật/tắt plugin | 4.1, 4.2 |

### 5.2 Đến lớp

1. Bật hotspot, 2 máy bắt hotspot, bật VM worker.
2. `hostname -I` trên cả 2 máy. IP khác `lab/.env` thì sửa `.env`, rồi `bash sync.sh` và dựng lại theo mục 1.1.
3. IP giữ nguyên: chờ 3–5 phút, rồi `cd ~/Project/DS/lab/lab4 && bash k8s/check.sh`. Thấy `!!` ở `/etc/hosts` thì chạy `bash k8s/update-hosts.sh`.
4. Mở sẵn terminal theo mục 5.1, activate venv, và **phóng chữ terminal to** cho thầy đọc.

### 5.3 Bớt log để dễ nhìn

| Chương trình | Tùy chọn |
|---|---|
| Agent (Lab 2, 3, 4) | `--quiet`: không in mỗi lần gửi |
| Server Lab 2 | `--quiet` hoặc `--raw` (in đúng dạng tuple của PDF) |
| Server Lab 3 | `--quiet --table-interval 0`, rồi gõ `status` khi cần |
| Server Lab 4 | `--quiet` |
| Analysis Lab 4 | Mặc định 1 dòng/máy. `--quiet`: chỉ lệnh, kết quả, cảnh báo |

### 5.4 Lỗi hay gặp

| Triệu chứng | Sửa |
|---|---|
| `Failed to resolve 'kafka-0'` / `Connection setup timed out` | IP pod đổi: `bash k8s/update-hosts.sh`, rồi chạy lại server/analysis |
| `Không mở được cổng 50051` | Server lab khác hoặc `hello` còn chạy, tắt đi |
| `sync.sh` treo hoặc lỗi SSH | `IP_WORKER` trong `.env` sai, hoặc không cùng mạng |
| Node `DEAD` nhầm | Worker quá tải. TTL đã là 10s, có thể tăng `--ttl 15` |
| Pod dồn hết sang worker | Fedora thiếu đĩa (`disk-pressure`): `df -h /` cần trống từ 9GB trở lên |
| Agent không thấy file `configs/`, `tools/` | `etcd_config.py` chạy trên **Fedora** |
