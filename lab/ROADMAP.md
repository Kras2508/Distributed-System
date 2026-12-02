# LỘ TRÌNH NHANH NHẤT: LAB 1 → 2 → 3 → 4 VÀ DEMO NGÀY CUỐI

Code của Lab 2, 3, 4 **đã viết xong và đã chạy thử** trên Fedora ngày 2026-12-02. Lab 3 và 4 được thử với etcd và Kafka chạy trong podman thay cho Kubernetes.

Việc còn lại:
1. Dựng lại Lab 1, **chỉ phần cần thiết**.
2. Chạy từng lab.
3. Tập demo.

| File | Dùng để |
|---|---|
| `ROADMAP.md` (file này) | Làm theo từng bước, từ đầu tới demo |
| `labX/instruction.md` | Code nào làm yêu cầu nào của PDF, giải thích để trả lời thầy |
| `labX/submission.md` | Kịch bản demo, câu hỏi có thể gặp, checklist |

Quy ước: 🟣 = máy **Fedora** của bạn (master), 🟠 = **VM Ubuntu** của bạn cùng nhóm (worker).

---

## Tổng thời gian dự kiến: khoảng 3 giờ

| Bước | Việc | Ai | Thời gian |
|---|---|---|---|
| 0 | Python trên mọi máy | 🟣🟠 | 15 phút |
| 0.5 | SSH giữa hai máy (tùy chọn) | 🟣🟠 | 5 phút |
| 1 | **Lab 1**: dựng lại cluster + Kafka + nginx (và etcd cho Lab 3/4) | 🟣🟠 | 45–60 phút |
| 2 | Lab 2 | 🟣🟠 | 15 phút |
| 3 | Lab 3 | 🟣🟠 | 20 phút |
| 4 | Lab 4 | 🟣🟠 | 30 phút |
| 5 | Tập kịch bản demo, quay video dự phòng | 🟣🟠 | 45 phút |

---

## Bước 0 – Python trên mọi máy (🟣🟠)

PDF Lab 2 ghim `grpcio==1.48.2`, bản này **chỉ chạy được tới Python 3.10**.

```bash
git clone https://github.com/Kras2508/Distributed-System.git ~/Project/DS   # 🟠 (🟣 đã có)
cd ~/Project/DS/lab
bash setup_venv.sh                 # tạo lab/venv, cài thư viện, sinh code gRPC cho lab2/3/4
source venv/bin/activate           # LÀM LẠI Ở MỖI TERMINAL MỚI
```
- 🟣 Venv đã có sẵn ở `lab/venv`, chạy lại `setup_venv.sh` chỉ để sinh code gRPC (vì `.gitignore` bỏ các file này).
- 🟠 Nếu script báo thiếu python3.10, chạy dòng `deadsnakes` mà script in ra. VM worker đã cài python3.10 từ Lab 1 nên có thể bỏ qua.


### 0.1 File `.env`: ghi IP một chỗ duy nhất

Mỗi máy có file **`lab/.env`** riêng (không đưa lên git). Mẫu là `lab/.env.example`:
```bash
IP_FEDORA=10.186.147.188     # IP Fedora (master)
IP_WORKER=10.186.147.155     # IP VM worker
HOST_FEDORA=fedora            # tên máy, dùng cho ssh/sync/client/agent (có trong /etc/hosts)
HOST_WORKER=worker
WORKER_USER=qbao             # user SSH của worker
```
- `setup_venv.sh` tự tạo `.env` từ mẫu nếu chưa có. Mở ra sửa IP: `nano ~/Project/DS/lab/.env`. 🟣 Fedora đã có sẵn file với IP hiện tại.
- **Hai loại biến:** `HOST_*` là **tên máy** (`fedora`, `worker`), dùng cho `ssh`, `sync.sh` và mặc định của `client.py`/`agent.py`/`server.py`/`etcd_config.py`. `IP_*` vẫn cần cho `master-rebuild.sh`, `worker-rebuild.sh`, `check.sh` vì chúng ghi `/etc/hosts` và chạy `kubeadm`. Đổi mạng thì sửa `IP_*`, tên máy không đổi. Tên chỉ dùng được sau khi `/etc/hosts` có `fedora` và `worker` (bước 1.5, hoặc do `*-rebuild.sh` ghi).
- **Mọi thứ tự đọc file này:** `master-rebuild.sh`, `worker-rebuild.sh`, `check.sh`, `sync.sh`, `client.py`/`agent.py` (mặc định `--server IP_FEDORA:50051 --etcd IP_FEDORA:32379`), `server.py` Lab 3, `tools/etcd_config.py`. Không cần gõ IP trong lệnh nữa. Vẫn truyền `--server ...` được nếu muốn ghi đè.
- **Đổi mạng:** sửa `lab/.env` trên Fedora, rồi `bash sync.sh`. Lần đầu (worker chưa có `.env`) sync sẽ chép luôn `.env` sang. Những lần sau, mỗi máy giữ `.env` riêng, nên sửa `.env` trên worker bằng tay (hoặc xóa nó rồi sync lại).
- `bash lab4/k8s/check.sh` báo `!!` nếu IP trong `.env` khác IP thật của máy.

### 0.2 Đồng bộ code Fedora → worker

```bash
bash sync.sh          # 🟣 chạy trong ~/Project/DS/lab; chỉ chép file thay đổi, bỏ qua venv và .env
```
Mỗi lần mình (Claude) sửa code trên Fedora, chạy lệnh này là worker có bản mới. Repo private nên worker không `git clone` được bằng mật khẩu. `sync.sh` dùng SSH, cần bật SSH trên worker (bước 0.5).

---

## Bước 0.5 – SSH: điều khiển máy kia ngay từ terminal của mình (tùy chọn, nên làm)

Với SSH, **một người ngồi một máy chạy được lệnh trên cả hai máy**, không phải đọc lệnh cho nhau hay gửi qua chat. Làm sau khi cả hai máy đã bắt cùng một mạng (hotspot), vì SSH cần hai máy thấy nhau.

### Hướng A: từ Fedora (🟣) điều khiển VM worker (🟠). Dùng nhiều nhất

🟠 Trên VM Ubuntu, bật SSH server (làm 1 lần):
```bash
sudo apt install -y openssh-server
sudo systemctl enable --now ssh
hostname -I                      # lấy <IP_WORKER>
whoami                           # lấy <USER_WORKER>
```
🟣 Trên Fedora:
```bash
ssh <USER_WORKER>@<IP_WORKER>    # lần đầu gõ "yes", rồi nhập mật khẩu của VM
```
Từ đây terminal này **chính là terminal của worker**: chạy `worker-rebuild.sh`, `client.py`, `agent.py`... Gõ `exit` để quay lại Fedora.

### Hướng B: từ máy bạn (🟠) điều khiển Fedora (🟣)

🟣 Fedora đã cài `openssh-server` nhưng đang tắt **[Đã thử]**. Bật lên:
```bash
sudo systemctl enable --now sshd
```
🟠 Trên máy bạn: `ssh kras@<IP_FEDORA>`, rồi nhập mật khẩu Fedora của bạn. Firewall Fedora đã tắt từ Lab 1, nên cổng 22 không bị chặn.

### Tiện thêm

```bash
# Không phải gõ mật khẩu mỗi lần (chạy ở máy đi kết nối, làm 1 lần)
ssh-keygen -t ed25519            # Enter hết
ssh-copy-id <USER_WORKER>@<IP_WORKER>

# Chạy 1 lệnh trên máy kia mà không cần vào hẳn
ssh <USER_WORKER>@<IP_WORKER> 'hostname -I; swapon --show'

# Chép file sang máy kia (ví dụ khi worker chưa git clone)
scp -r ~/Project/DS/lab/lab4/k8s <USER_WORKER>@<IP_WORKER>:~/

# Sau bước 1.3, /etc/hosts đã có tên "worker", nên gõ tên thay cho IP được
ssh <USER_WORKER>@worker
```

Lưu ý:
- **IP đổi thì phải dùng IP mới.** Lệnh `ssh` báo "REMOTE HOST IDENTIFICATION HAS CHANGED" khi IP cũ giờ thuộc máy khác, thì chạy `ssh-keygen -R <IP>`.
- Chỉ bật SSH trong mạng hotspot của nhóm. Xong lab thì có thể tắt: `sudo systemctl disable --now sshd` (Fedora), `sudo systemctl disable --now ssh` (Ubuntu).
- `ssh: connect ... Connection refused`: SSH server chưa bật. `No route to host` hoặc treo: hai máy không cùng mạng, hoặc VM không ở chế độ Bridged.

---

## Bước 1 – Lab 1: dựng lại, chỉ phần cần thiết

### 1.1 Cái gì còn, cái gì phải làm lại

**[Đã thử]** Kiểm tra trên 🟣 ngày 2026-12-02:

| Phần Lab 1 | Trạng thái trên 🟣 | Làm gì |
|---|---|---|
| Mục 1.7–1.9: gói containerd, kubeadm, kubelet, kubectl | ✅ còn | **Bỏ qua** |
| Mục 1.8: containerd `SystemdCgroup = true` | ✅ còn | Bỏ qua |
| Mục 1.6: module kernel, sysctl | ✅ còn | Bỏ qua |
| Mục 1.2: SELinux permissive | ✅ còn | Bỏ qua |
| Mục 1.3: firewall tắt | ✅ còn (disabled) | Bỏ qua |
| Mục 2: chặn NetworkManager với card Calico | ✅ còn | Bỏ qua |
| Mục 1.1: tắt swap | ❌ **zram đã bật lại** (đã chạy `recover.md` mục 3) | Script tự tắt |
| Mục 1.5: `/etc/hosts` | ❌ còn IP cũ `10.44.39.x` | Script tự sửa |
| Mục 3: `kubeadm init`, Calico, join | ❌ gắn với IP cũ | Script tự reset + init |
| Mục 4–5: nginx, local-path, Kafka, topic | ❌ mất cùng cluster | `deploy.sh` tự làm |

🟠 Worker chưa kiểm tra được, nhưng script worker cũng **chỉ tạo lại phần thiếu**. Thiếu gói (`kubeadm`, `containerd`) thì script dừng và nhắc làm Lab 1 mục 1.7–1.9.

Hai script `master-rebuild.sh` và `worker-rebuild.sh` kiểm tra lại từng mục trên: thiếu thì tạo lại, có rồi thì bỏ qua. Bạn **không phải** làm lại tay từng mục của Lab 1.

### 1.2 Hotspot: chọn mạng trước khi dựng

Cluster gắn chặt với IP. IP đổi là cluster hỏng.
1. Cả 🟣 và 🟠 bắt **hotspot 5G** của điện thoại sẽ dùng hôm demo. VM 🟠 để mạng **Bridged** qua card Wi-Fi.
2. Ghi lại IP: `hostname -I` trên cả hai máy. Ping thử hai chiều.
3. **Tắt hotspot, bật lại, kết nối lại**, xem IP có giữ nguyên không.
   - Giữ nguyên: tốt, hôm demo dùng đúng điện thoại này.
   - Đổi: vẫn làm được, nhưng hôm demo phải chạy lại 1.3–1.5 (khoảng 20 phút).

### 1.3 Master (🟣)

```bash
cd ~/Project/DS/lab/lab4
bash k8s/master-rebuild.sh          # IP lấy từ lab/.env
```
Script làm các việc sau:
- Tắt swap/zram.
- Tạo lại cấu hình Lab 1 nếu thiếu.
- Sửa `/etc/hosts` (`fedora`, `worker`).
- `kubeadm reset`, rồi `kubeadm init --pod-network-cidr=10.244.0.0/16`.
- Gỡ taint master, cài Calico.
- Cuối cùng **in ra lệnh để gửi cho worker**.

> ⚠️ Khác Lab 1: pod CIDR là `10.244.0.0/16`. Lab 1 dùng mặc định `192.168.0.0/16` của Calico, dải này **trùng** với Wi-Fi nhà bạn (`192.168.0.x`) và có thể trùng với hotspot, làm hỏng mạng pod.

### 1.4 Worker (🟠)

Dán lệnh master in ra, có dạng:
```bash
cd ~/Project/DS/lab/lab4
bash k8s/worker-rebuild.sh "sudo kubeadm join fedora:6443 --token ... --discovery-token-ca-cert-hash sha256:..."
```

### 1.5 Deploy (🟣, 1 lệnh)

```bash
kubectl get nodes          # chờ cả 2 Ready (2-3 phút cho Calico)
bash k8s/deploy.sh
```
Script làm các việc sau:
- `local-path`, **Kafka** (manifest Lab 1, 2 broker), **nginx** 2 replica ở NodePort `30080`.
- **etcd** (cho Lab 3/4) và NodePort `32379`.
- Tạo topic `lab-1`, `monitor-data`, `monitor-cmd`, `monitor-result`.
- Ghi IP pod `kafka-*`, `etcd-0` vào `/etc/hosts`.

Cuối cùng script in tham số `--server ... --etcd ...` cho các lab sau.

### 1.6 Kiểm tra Lab 1 (đây cũng là phần demo Lab 1)

```bash
kubectl get nodes -o wide                 # 2 node Ready
kubectl get pods -A -o wide               # calico, coredns, kafka-0/1, etcd-0, web-app x2: Running
# nginx: mở trình duyệt http://<IP_FEDORA>:30080  -> "Welcome to nginx!"
cd ~/Project/DS/lab/lab1/Kafka && source ../../venv/bin/activate
python consumer.py                        # terminal 1
python producer.py                        # terminal 2 -> consumer in 10 message
```
Lab 1 có phần mở rộng 3 broker: thay `k8s/kafka.yaml` bằng `../lab1/Kafka/kafka-3.yaml` rồi làm theo Lab 1 mục 6. Phần này không bắt buộc cho Lab 2–4.

Công cụ hữu ích: `bash k8s/check.sh` kiểm tra IP, swap, `/etc/hosts`, NodePort etcd. `bash k8s/update-hosts.sh` sửa `/etc/hosts` khi IP pod đổi.

---

## Bước 2 – Lab 2 (không phụ thuộc cluster)

Mỗi terminal: `cd ~/Project/DS/lab/lab2 && source ../venv/bin/activate`.
```bash
python server.py                                   # 🟣
python client.py                                   # 🟣 và 🟠 (server lấy từ lab/.env)
```
Gõ vào terminal của server: `list`, `<host> uptime`, `* hostname`, `<host> ls /khongco`.

Chưa có máy thứ 2 thì thử trên 1 máy: `python client.py --hostname test-a` và `--hostname test-b`.

---

## Bước 3 – Lab 3

Mỗi terminal: `cd ~/Project/DS/lab/lab3 && source ../venv/bin/activate`.
```bash
python server.py --quiet --table-interval 0                                 # 🟣
python client.py                                                           # 🟣 và 🟠
```
Gõ vào terminal của server:
```text
status
config <host> {"interval": 3, "metrics": ["cpu", "memory"]}
config <host> {"interval": "sai"
config * {"interval": 10}
```
Thử `kill -9` agent trên 🟠: khoảng 10 giây sau server báo `DEAD`.

---

## Bước 4 – Lab 4

Mỗi terminal: `cd ~/Project/DS/lab/lab4 && source ../venv/bin/activate`.
```bash
python server/server.py --kafka kafka-0:9092,kafka-1:9092 --quiet               # 🟣 T1
python analysis/analysis.py --kafka kafka-0:9092,kafka-1:9092 --cpu-alert 80    # 🟣 T2
python agent/agent.py --quiet                                                   # 🟣 T3 và 🟠
# 🟣 T4: đổi cấu hình / plugin
python tools/etcd_config.py put <host> configs/dedup.json
python tools/etcd_config.py put <host> configs/all-plugins.json
python tools/etcd_config.py list
```
Gõ vào analysis app: `<host> uptime`, `* hostname`, `summary`.

**Bớt log:**

| Chương trình | Tùy chọn |
|---|---|
| Analysis | Mặc định mỗi máy 1 dòng mỗi chu kỳ. `--quiet`: không in dữ liệu, chỉ in lệnh, kết quả, cảnh báo (xem số liệu bằng `summary`). `--raw`: in từng bản ghi |
| Agent (Lab 2, 3, 4) | `--quiet`: không in mỗi lần gửi, vẫn in config, plugin, lệnh, lỗi |
| Server (Lab 2, 3, 4) | `--quiet`: không in dữ liệu nhận được. Lab 3 thêm `--table-interval 0` |

**Nộp bài:** chạy `bash lab4/make_zip.sh <MSSV1> <MSSV2>` từ thư mục `lab/`. Lệnh tạo ra `lab/<MSSV1>_<MSSV2>.zip`.

---

## Bước 5 – Demo ngày cuối: một lần dựng, kể đủ 4 lab

Hạ tầng của bước 1 phục vụ cho cả 4 lab, nên chỉ cần dựng một lần.

| # | Lab | Làm gì | Thời gian |
|---|---|---|---|
| 1 | 1 | Bước 1.6: nodes, pods, nginx, producer/consumer | 2 phút |
| 2 | 2 | `lab2/`: server + agent 2 máy, lệnh đúng/sai, tắt 1 agent | 2 phút |
| 3 | 3 | `lab3/`: `status`, `config` đổi interval, `kill -9` thấy DEAD | 3 phút |
| 4 | 4 | `lab4/`: dữ liệu ở analysis app, lệnh qua Kafka, bật/tắt plugin bằng etcd | 4 phút |

Chi tiết từng phần: `labX/submission.md` mục 4. Lab 1: `lab1/submission.md`.

### Giữ setup tới ngày demo

- **Tắt máy bình thường** giữa các buổi. Bật lại thì kubelet và pod tự chạy lại, **nếu IP không đổi**.
- `master-rebuild.sh` đã tắt zram vĩnh viễn, nhưng sau mỗi lần bật máy vẫn chạy `bash k8s/check.sh`. Script báo ngay nếu IP đổi, swap còn bật, hoặc `/etc/hosts` cũ.
- **Hôm demo:** bật hotspot **trước**, cả 2 máy bắt hotspot, **rồi mới** bật VM và kiểm tra.
- **Phương án cuối cùng:** quay video demo đầy đủ ngay khi chạy được.
