# LỘ TRÌNH NHANH NHẤT: LAB 2 → 3 → 4 VÀ DEMO NGÀY CUỐI

Code của cả 3 lab **đã viết xong và đã chạy thử** trên máy Fedora (ngày 2026-12-02):
- Lab 2: 1 server, 2 agent.
- Lab 3, Lab 4: etcd 3.6.0 và Kafka chạy trong podman thay cho Kubernetes.

Bạn chỉ còn phải **dựng hạ tầng, chạy, và tập demo**.

| File | Dùng để |
|---|---|
| `ROADMAP.md` (file này) | Làm theo từng bước, từ đầu tới demo |
| `labX/instruction.md` | Code nào làm yêu cầu nào của PDF, giải thích để trả lời thầy |
| `labX/submission.md` | Kịch bản demo, câu hỏi có thể gặp, checklist |

Quy ước: 🟣 = máy **Fedora** của bạn (master), 🟠 = máy **bạn cùng nhóm** (VM Ubuntu worker, hoặc máy Linux bất kỳ).

---

## Tổng thời gian dự kiến: khoảng 3–4 giờ

| Bước | Việc | Ai | Thời gian |
|---|---|---|---|
| 0 | Chuẩn bị Python trên mọi máy | 🟣🟠 | 15 phút |
| 1 | Chạy Lab 2 trên một máy, rồi trên hai máy | 🟣🟠 | 20 phút |
| 2 | Dựng lại cluster K8s trên hotspot | 🟣🟠 | 30–45 phút |
| 3 | Deploy Kafka + etcd + nginx bằng 1 lệnh | 🟣 | 10–15 phút |
| 4 | Chạy Lab 3 | 🟣🟠 | 20 phút |
| 5 | Chạy Lab 4 | 🟣🟠 | 30 phút |
| 6 | Tập kịch bản demo, quay video dự phòng | 🟣🟠 | 45 phút |

Lab 2 **không cần Kubernetes**, nên làm bước 1 ngay cả khi cluster chưa dựng.

---

## Bước 0 – Python trên mọi máy (🟣🟠)

PDF ghim `grpcio==1.48.2`, bản này **chỉ chạy được tới Python 3.10**.

```bash
git clone <repo> ~/Project/DS      # hoặc copy cả thư mục lab/ sang máy bạn
cd ~/Project/DS/lab
bash setup_venv.sh                 # tạo lab/venv, cài thư viện, sinh code gRPC cho lab2/3/4
source venv/bin/activate           # LÀM LẠI Ở MỖI TERMINAL MỚI
```

- 🟣 Fedora đã có `python3.10` và **venv đã được tạo sẵn** ở `lab/venv`.
- 🟠 Ubuntu: nếu script báo thiếu python3.10, chạy dòng `add-apt-repository ... deadsnakes` mà script in ra. VM worker của Lab 1 đã cài python3.10 nên có thể bỏ qua.

---

## Bước 1 – Lab 2 (không cần cluster)

**Thử trên 1 máy (🟣)**, mở 3 terminal, mỗi terminal `cd ~/Project/DS/lab/lab2 && source ../venv/bin/activate`:
```bash
python server.py                                     # terminal 1
python client.py --hostname test-a --interval 3      # terminal 2
python client.py --hostname test-b --interval 3      # terminal 3
```
Gõ vào terminal của server: `list`, `test-a uptime`, `* hostname`, `test-b ls /khongco`.

**Thử trên 2 máy:** 🟣 chạy `python server.py`. 🟠 chạy `python client.py --server <IP_FEDORA>:50051`.
Lấy IP bằng `hostname -I`. Firewall Fedora phải tắt: `sudo systemctl stop firewalld`.

---

## Bước 2 – Dựng lại cluster (cách B: hotspot 5G)

### 2.1 Trước tiên: kiểm tra hotspot có giữ IP không

Cả 2 máy bắt hotspot, ghi lại `hostname -I`. **Tắt hotspot, bật lại, kết nối lại**, rồi xem IP có giữ nguyên không.
- Giữ nguyên: dựng cluster trên hotspot này. Hôm demo dùng **đúng điện thoại này**.
- Đổi: hôm demo vẫn làm được, nhưng phải chạy lại bước 2.2–3 tại lớp (khoảng 20 phút). Script đã có sẵn.

VM Ubuntu phải để mạng **Bridged** qua card Wi-Fi để nhận IP từ hotspot giống máy thật.

### 2.2 Master (🟣)

```bash
cd ~/Project/DS/lab/lab4
bash k8s/master-rebuild.sh <IP_FEDORA> <IP_WORKER>
```
Script này làm các việc sau: tắt swap/zram, SELinux, firewall. Sửa `/etc/hosts`. Reset cluster cũ. Chạy `kubeadm init` với pod CIDR `10.244.0.0/16`. Gỡ taint master. Cài Calico. Cuối cùng **in ra một lệnh để gửi cho worker**.

> ⚠️ Lab 1 dùng dải pod mặc định `192.168.0.0/16` của Calico. Dải này **trùng** với Wi-Fi nhà bạn (`192.168.0.x`) và có thể trùng với hotspot. Script mới dùng `10.244.0.0/16` để tránh lỗi này.

> Máy đã cài sẵn containerd, kubeadm, kubelet, kubectl từ Lab 1, nên không cài lại. Nếu đã chạy `../lab1/recover.md` mục 1.3 (gỡ cài đặt), phải làm lại Lab 1 mục 1.7–1.9 trước.

### 2.3 Worker (🟠)

Dán lệnh master in ra, có dạng:
```bash
bash k8s/worker-rebuild.sh <IP_FEDORA> <IP_WORKER> "sudo kubeadm join fedora:6443 --token ... --discovery-token-ca-cert-hash sha256:..."
```
(Worker cần có thư mục `lab4/k8s/`, hoặc chép tay nội dung `worker-rebuild.sh`.)

### 2.4 Kiểm tra (🟣)

```bash
kubectl get nodes          # cả 2 Ready (chờ 2-3 phút cho Calico)
```

---

## Bước 3 – Deploy hạ tầng (🟣, 1 lệnh)

```bash
cd ~/Project/DS/lab/lab4
bash k8s/deploy.sh
```
Script này làm các việc sau:
- Cài `local-path`, deploy Kafka (manifest Lab 1, 2 broker), etcd (manifest PDF Lab 3), và NodePort `32379` cho etcd.
- Tạo nginx 2 replica tại `http://<IP_FEDORA>:30080` để demo Lab 1.
- Tạo 3 topic `monitor-data`, `monitor-cmd`, `monitor-result`.
- Ghi IP pod `kafka-*`, `etcd-0` vào `/etc/hosts`.

Cuối cùng script in ra tham số `--server ... --etcd ...` cho agent.

Mỗi lần pod bị tạo lại (IP pod đổi): `bash k8s/update-hosts.sh`. Kiểm tra nhanh mọi thứ: `bash k8s/check.sh`.

---

## Bước 4 – Lab 3

```bash
cd ~/Project/DS/lab/lab3 && source ../venv/bin/activate
# 🟣 server (chạy được trước hay sau agent đều được)
python server.py --etcd <IP_FEDORA>:32379
# 🟣 và 🟠: mỗi máy một agent
python client.py --server <IP_FEDORA>:50051 --etcd <IP_FEDORA>:32379
```
Gõ vào terminal của server:
```text
status
config fedora {"interval": 3, "metrics": ["cpu", "memory"]}
config fedora {"interval": "sai"
config * {"interval": 10}
```
Thử `kill -9 <PID agent>` trên 🟠: khoảng 6 giây sau server báo `DEAD`.

---

## Bước 5 – Lab 4

Mở 4 terminal, mỗi terminal `cd ~/Project/DS/lab/lab4 && source ../venv/bin/activate`:
```bash
# 🟣 T1: gRPC server / broker
python server/server.py --kafka kafka-0:9092,kafka-1:9092
# 🟣 T2: analysis app
python analysis/analysis.py --kafka kafka-0:9092,kafka-1:9092 --cpu-alert 80
# 🟣 T3 và 🟠: agent
python agent/agent.py --server <IP_FEDORA>:50051 --etcd <IP_FEDORA>:32379
# 🟣 T4: đổi cấu hình / plugin
python tools/etcd_config.py --etcd <IP_FEDORA>:32379 put fedora configs/dedup.json
python tools/etcd_config.py --etcd <IP_FEDORA>:32379 put fedora configs/all-plugins.json
python tools/etcd_config.py --etcd <IP_FEDORA>:32379 list
```
Gõ vào analysis app: `fedora uptime`, `* hostname`.

**Nộp bài:** `bash lab4/make_zip.sh <MSSV1> <MSSV2>`, chạy từ thư mục `lab/`. Lệnh tạo ra `lab/<MSSV1>_<MSSV2>.zip`.

---

## Bước 6 – Demo ngày cuối: một hệ thống, kể cả 4 lab

Lab 4 bao gồm mọi lab trước, nên **chỉ cần dựng hệ thống Lab 4 một lần**, rồi chỉ ra phần nào thuộc lab nào. Lab 3 có server riêng (bảng sức khỏe hệ thống), nên demo Lab 3 bằng chính code `lab3/` trước, rồi chuyển sang `lab4/`.

| # | Lab | Làm gì | Thời gian |
|---|---|---|---|
| 1 | 1 | `kubectl get nodes -o wide`, `kubectl get pods -A`. Mở `http://<IP_FEDORA>:30080` | 1 phút |
| 2 | 1 | `cd lab1/Kafka && BOOTSTRAP=kafka-0:9092,kafka-1:9092 python consumer.py`, rồi chạy `producer.py` ở terminal khác | 1 phút |
| 3 | 2 | `lab2/`: server + agent 2 máy, gửi lệnh `<host> uptime`, lệnh lỗi, tắt 1 agent | 2 phút |
| 4 | 3 | `lab3/`: `status`, `config ...` đổi interval, `kill -9` agent thấy DEAD | 3 phút |
| 5 | 4 | `lab4/`: dữ liệu ở analysis app, lệnh qua Kafka, bật/tắt plugin bằng etcd | 4 phút |

Chi tiết từng phần ở `labX/submission.md` mục 4.

### Giữ setup tới ngày demo

- **Tắt máy bình thường** giữa các buổi. Bật lại thì kubelet và các pod tự chạy lại, **nếu IP không đổi**.
- Mỗi lần bật lại máy: Fedora bật lại zram swap, làm kubelet không chạy. Chạy `sudo swapoff -a`. (`master-rebuild.sh` đã tạo file tắt zram vĩnh viễn, nhưng vẫn nên kiểm tra bằng `swapon --show`.)
- Rồi chạy `bash k8s/check.sh`. Script báo ngay nếu IP đổi, swap còn bật, hoặc IP pod trong `/etc/hosts` cũ.
- **Hôm demo:** bật hotspot **trước**, cả 2 máy bắt hotspot, **rồi mới** khởi động lại cluster (hoặc chạy `check.sh`).
- **Phương án cuối cùng:** quay video demo đầy đủ ngay khi chạy được.
