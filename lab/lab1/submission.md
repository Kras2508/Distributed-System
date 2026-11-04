# LAB 1 – HƯỚNG DẪN NỘP BÀI (BÁO CÁO + VIDEO)

Theo PDF mục 3: làm **theo nhóm**, nộp **1 báo cáo viết** và **1 video demo** về cách triển khai và kết quả. **Không cần thuyết trình hay demo trực tiếp** trong buổi lab cuối.

> PDF không nêu định dạng/hạn nộp/nơi nộp cụ thể (PDF, mp4, link…). Hỏi thầy hoặc xem thông báo của lớp để chắc chắn.

## 1. Cần nộp gì

| # | Sản phẩm | Ghi chú |
|---|---|---|
| 1 | **Báo cáo** (Word/PDF) | Theo dàn ý mục 3 bên dưới, có ảnh chụp làm bằng chứng |
| 2 | **Video demo** | Theo kịch bản mục 2, nên 8–15 phút (hỏi thầy nếu có giới hạn) |
| 3 | (Nếu thầy yêu cầu) file `kafka.yaml`, `producer.py`, `consumer.py` | Đính kèm hoặc dán vào phụ lục báo cáo |

Trước khi quay/chụp, **cluster phải chạy ổn** (`kubectl get nodes` cả hai Ready). PDF nhắc: IP đổi thì cluster hỏng, phải reset và làm lại — nên làm xong thì quay/chụp ngay một lượt, đừng để qua ngày.

## 2. Video demo – kịch bản copy-paste (không thuyết minh)

Thầy chỉ cần xem **implementation và kết quả**, nên video chỉ là chạy lệnh và để output hiện trên màn hình. Mỗi cảnh dưới đây là **một khối lệnh dán nguyên vào terminal**. Cảnh nào ghi hai máy thì dán khối của máy nào vào terminal máy đó.

Ký hiệu: 🟣 = MASTER (Fedora, `kras@fedora`), 🟠 = WORKER (Ubuntu VM, `worker`).

### 2.0 Chuẩn bị (không quay)

Video đi theo mạch: **cluster → nginx → Kafka 2 broker (bản gốc của thầy) → nâng lên 3 broker (phần mở rộng) ngay trong video**.

#### Bước A – Lấy quyền SSH vào VM worker (làm một lần)
🟠 **WORKER** – bạn của bạn làm trong VM Ubuntu rồi gửi cho bạn **username**, **IP** và **mật khẩu** (hoặc public key):
```bash
sudo apt install openssh-server -y
sudo systemctl enable --now ssh
whoami; hostname -I
```
🟣 **MASTER** – bạn tự làm trên máy mình (thay `<USER_WORKER>`, ví dụ `qbao`):
```bash
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N ""      # bỏ qua nếu đã có key
ssh-copy-id <USER_WORKER>@worker                       # nhập mật khẩu worker một lần duy nhất
ssh <USER_WORKER>@worker hostname                      # kết nối thử trước, gõ yes nếu hỏi, để không hiện hộp thoại trong video
```
Mật khẩu `sudo` trên worker vẫn cần (SSH key không thay nó); cảnh 1 có lệnh `sudo -v` để nhập một lần.

#### Bước B – Dựng cụm 2 broker và chạy thử (không quay)
Cụm phải ở trạng thái **Kafka 2 broker** khi bấm quay, vì video sẽ nâng lên 3 broker trực tiếp.

🟣 **MASTER**:
```bash
# 1. Mạng và cluster
ping -c 2 worker
ssh <USER_WORKER>@worker 'hostname; hostname -I'
kubectl get nodes -o wide                         # 2 node Ready, đúng IP cố định
kubectl get pods -A | grep -v Running             # chỉ in dòng tiêu đề = mọi pod Running (calico-node phải 1/1)

# 2. Kafka 2 broker (bản gốc)
cd ~/Project/DS/lab/lab1/Kafka
kubectl apply -f https://raw.githubusercontent.com/rancher/local-path-provisioner/master/deploy/local-path-storage.yaml
kubectl create namespace kafka
kubectl apply -f kafka.yaml
kubectl get pods -n kafka -o wide -w              # chờ kafka-0, kafka-1 đều 1/1 Running rồi Ctrl+C

# 3. /etc/hosts cho 2 broker, cập nhật cả master và worker bằng một script
~/Project/DS/lab/lab1/Kafka/kafka-sync.sh 2

# 4. Python client
source $HOME/dissys/bin/activate && python -c "import confluent_kafka; print(confluent_kafka.version())"

# 5. Chạy thử bằng topic tạm rồi xóa
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --create --bootstrap-server localhost:9092 --topic smoke-test --partitions 2
TOPIC=smoke-test python consumer.py               # terminal 1
TOPIC=smoke-test python producer.py               # terminal 2, thấy [0] và [1], rồi Ctrl+C consumer
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --delete --bootstrap-server localhost:9092 --topic smoke-test

# 6. Tải trước image cho nginx (để pod lên nhanh trong video), rồi dọn
kubectl create deployment warm --image nginx --replicas 2; kubectl rollout status deployment/warm; kubectl delete deployment warm
kubectl get deployment web-app                    # mong đợi: NotFound
```
Thử các lệnh cần `sudo` trên worker một lần (`-t` để nhập được mật khẩu sudo):
```bash
ssh -t <USER_WORKER>@worker 'sudo ufw status; sudo systemctl status kubelet --no-pager | head -3'
```
**Quan trọng:** không tạo trước topic `lab-1-p` và `lab-1-ex`; video sẽ tạo chúng. Chưa nâng lên `kafka-3.yaml` trước khi quay.

#### Bước B2 – Chuẩn bị worker để chạy consumer (làm một lần)
Worker chỉ chạy `consumer.py`; mọi cập nhật `/etc/hosts` sau này do `kafka-sync.sh` ở master lo. Trên 🟣 **MASTER**:
```bash
scp ~/Project/DS/lab/lab1/Kafka/consumer.py <USER_WORKER>@worker:~/
ssh -t <USER_WORKER>@worker 'sudo apt install -y python3-venv python3-pip && python3 -m venv $HOME/dissys && $HOME/dissys/bin/pip install --upgrade pip confluent_kafka'
~/Project/DS/lab/lab1/Kafka/kafka-sync.sh 2
ssh <USER_WORKER>@worker 'nc -zv kafka-0 9092; nc -zv kafka-1 9092'      # cả hai phải succeeded
```
`kafka-sync.sh` mặc định đăng nhập worker bằng `qbao`; user khác thì chạy `WORKER_USER=<tên> ./kafka-sync.sh 2`.

#### Bước C – Bố cục màn hình và quay
- **2 terminal cạnh nhau**: trái là 🟣 master, phải là 🟠 worker (SSH ở cảnh 1). Font ≥ 16pt.
- Mỗi terminal gõ sẵn `clear`. Quay bằng OBS hoặc `Ctrl+Alt+Shift+R`.
- Ở terminal 🟣 master, mở venv và đặt topic của phần 2 broker (một lần, trước khi quay):
```bash
cd ~/Project/DS/lab/lab1/Kafka
source $HOME/dissys/bin/activate
export TOPIC=lab-1-p
```
- Giữa các cảnh dừng ~3 giây cho thầy đọc output, rồi `clear`.
- Mật khẩu khi gõ không hiện chữ; nên dùng SSH key để khỏi lộ trong video.
- **Không để IP đổi giữa chừng** (kiểm tra `hostname -I` trên hai máy). IP đổi là Calico và Kafka hỏng; xem `instruction.md` mục 5.9.

#### Quay lại (retake) từ cụm 3 broker về 2 broker
Cần khi quay hỏng và muốn quay lại từ đầu; **topic và dữ liệu sẽ mất**:
```bash
kubectl delete configmap kafka-config -n kafka; kubectl delete service kafka-service -n kafka; kubectl delete statefulset kafka -n kafka; kubectl delete pvc -l app=kafka -n kafka
kubectl apply -f ~/Project/DS/lab/lab1/Kafka/kafka.yaml
kubectl get pods -n kafka -o wide -w
~/Project/DS/lab/lab1/Kafka/kafka-sync.sh 2
unset BOOTSTRAP; export TOPIC=lab-1-p
kubectl delete svc web-app; kubectl delete deployment web-app
```

### Cảnh 1 – Mở 2 bên và thông tin hai máy
**Bước đầu tiên trong video:** ở terminal bên phải, SSH vào worker rồi nhập mật khẩu (hoặc tự vào nếu đã `ssh-copy-id`). Sau lệnh này, terminal phải **chính là máy worker**: prompt đổi thành `<USER_WORKER>@worker`.

🟣 **MASTER** (terminal phải, dùng để mở worker)
```bash
ssh <USER_WORKER>@worker
```
🟠 **WORKER** (ngay sau khi đăng nhập) – nhập mật khẩu sudo một lần để cảnh 2 và 4 không bị hỏi lại (nhớ khoảng 15 phút):
```bash
sudo -v
```
Rồi chạy thông tin hai máy:

🟣 **MASTER** (terminal trái)
```bash
clear; hostname; hostname -I; cat /etc/hosts
```
🟠 **WORKER** (terminal phải)
```bash
clear; hostname; hostname -I; cat /etc/hosts
```
Nếu `sudo` hỏi lại mật khẩu (quá 15 phút giữa các cảnh) thì chạy lại `sudo -v` ở terminal worker.

### Cảnh 2 – Cấu hình hệ thống (swap, SELinux, firewall, kernel)
🟣 **MASTER**
```bash
clear; hostname; echo "--- swap (rỗng = tắt) ---"; swapon --show; echo "--- SELinux ---"; getenforce; echo "--- firewalld ---"; systemctl is-enabled firewalld; systemctl is-active firewalld; echo "--- kernel ---"; lsmod | grep -E 'overlay|br_netfilter'; sysctl net.ipv4.ip_forward net.bridge.bridge-nf-call-iptables net.bridge.bridge-nf-call-ip6tables
```
🟠 **WORKER**
```bash
clear; hostname; echo "--- swap (rỗng = tắt) ---"; swapon --show; echo "--- ufw ---"; sudo ufw status; echo "--- kernel ---"; lsmod | grep -E 'overlay|br_netfilter'; sysctl net.ipv4.ip_forward net.bridge.bridge-nf-call-iptables net.bridge.bridge-nf-call-ip6tables
```

### Cảnh 3 – containerd và công cụ Kubernetes
🟣 **MASTER** và 🟠 **WORKER** (cùng một khối, dán vào cả hai)
```bash
clear; hostname; grep -nE 'SystemdCgroup|sandbox_image' /etc/containerd/config.toml; systemctl is-active containerd kubelet; kubeadm version -o short; kubelet --version
```

### Cảnh 4 – Cluster sẵn sàng
🟣 **MASTER**
```bash
clear; kubectl get nodes -o wide; kubectl get pods --all-namespaces
```
🟠 **WORKER** (chứng minh worker đang chạy kubelet)
```bash
clear; hostname; sudo systemctl status kubelet --no-pager | head -5
```

### Cảnh 5 – Test Nginx (2 replicas, NodePort)
🟣 **MASTER**
```bash
clear; kubectl create deployment web-app --image nginx --replicas 2; kubectl expose deployment web-app --type NodePort --port 80; kubectl rollout status deployment/web-app; kubectl get svc web-app; kubectl get pods -o wide; NODEPORT=$(kubectl get svc web-app -o jsonpath='{.spec.ports[0].nodePort}'); echo "NodePort = $NODEPORT"; curl -s http://fedora:$NODEPORT | head -5
```
Mở trình duyệt (cho thấy "Welcome to nginx!"):
```bash
xdg-open http://$(hostname -I | awk '{print $1}'):$NODEPORT
```
🟠 **WORKER** (gọi nginx từ máy kia; thay `<NODEPORT>` bằng số vừa in ra)
```bash
clear; hostname; curl -s http://fedora:<NODEPORT> | head -5
```

### Cảnh 6 – Kafka 2 broker (bản gốc của thầy)
🟣 **MASTER**
```bash
clear; kubectl get storageclass; kubectl get all,configmap,pvc -n kafka; kubectl get pods -n kafka -o wide
```
Cho thầy thấy cấu hình 2 broker (3 dòng liên quan quorum và replicas):
```bash
grep -nE 'replicas:|quorum' kafka.yaml
```

### Cảnh 7 – Tạo topic 2 partition
🟣 **MASTER**
Tên topic ghi **thẳng vào lệnh** (không dùng `$TOPIC`), để không bị lỗi khi biến trống. `export TOPIC=lab-1-p` ở đầu để cảnh 8 (producer trên master) dùng đúng topic này:
```bash
clear; export TOPIC=lab-1-p; echo "TOPIC=$TOPIC"; kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --create --bootstrap-server localhost:9092 --topic lab-1-p --partitions 2; kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --describe --bootstrap-server localhost:9092 --topic lab-1-p
```
Nếu báo `already exists` thì topic còn sót từ lần thử trước. Xóa rồi chạy lại khối trên:
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --delete --bootstrap-server localhost:9092 --topic lab-1-p
```

### Cảnh 8 – Producer (master) và Consumer (worker), 2 broker
Producer chạy trên master, consumer chạy trên worker: thầy thấy message đi từ máy này sang máy kia. Hai terminal: trái là 🟣 master, phải là 🟠 worker. Consumer chạy từ master qua SSH nên **không phải gõ gì trên worker**.

🟣 **MASTER** (terminal trái) – kiểm tra hosts và biến:
```bash
clear; grep kafka /etc/hosts; echo "bootstrap = ${BOOTSTRAP:-kafka-0:9092,kafka-1:9092} | topic = $TOPIC"
```
🟠 **WORKER** (terminal phải, nơi consumer chạy; chạy trước, để chạy):
```bash
clear; ssh -t <USER_WORKER>@worker 'hostname; grep kafka /etc/hosts; source ~/dissys/bin/activate && TOPIC=lab-1-p python ~/consumer.py'
```
🟣 **MASTER** (terminal trái, chạy producer sau khi consumer đã chạy ~15 giây):
```bash
python producer.py
```
Thấy `Message delivered to lab-1-p [0]` và `[1]` ở master, và consumer ở worker in `Received message: Hello Kafka ...`. `Ctrl+C` terminal phải để dừng consumer.

### Cảnh 9 – Phần mở rộng: nâng Kafka lên 3 broker
🟣 **MASTER**
```bash
clear; cd ~/Project/DS/lab/lab1/Kafka; diff kafka.yaml kafka-3.yaml
```
Diff cho thầy thấy đúng 3 chỗ khác: `replicas: 3` và 2 dòng quorum có `kafka-2`. Rồi nâng cấp (cắt đoạn chờ khi dựng video):
```bash
kubectl apply -f kafka-3.yaml; kubectl rollout restart statefulset kafka -n kafka; kubectl rollout status statefulset kafka -n kafka; kubectl get pods -n kafka -o wide
```
Cập nhật `/etc/hosts` của **cả master và worker** bằng một lệnh (pod mới có IP mới, có thêm `kafka-2`):
```bash
./kafka-sync.sh 3
```
Kiểm tra cụm khỏe (không được in dòng nào) và quorum 3 voter:
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --unavailable-partitions; kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-metadata-quorum.sh --bootstrap-server localhost:9092 describe --status
```
Nếu `--unavailable-partitions` vẫn in dòng `Leader: none` thì chờ 30 giây chạy lại; vẫn lỗi thì xem `instruction.md` mục 5.9 (thường do `calico-node` 0/1 hoặc IP worker đổi).

### Cảnh 10 – Topic 3 partition, 3 replica; producer (master) và consumer (worker)
🟣 **MASTER**
```bash
clear; export TOPIC=lab-1-ex; export BOOTSTRAP=kafka-0:9092,kafka-1:9092,kafka-2:9092; kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --create --bootstrap-server localhost:9092 --topic $TOPIC --partitions 3 --replication-factor 3; kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --describe --bootstrap-server localhost:9092 --topic $TOPIC
```
🟠 **WORKER** (terminal phải, consumer, chạy trước):
```bash
clear; ssh -t <USER_WORKER>@worker 'hostname; grep kafka /etc/hosts; source ~/dissys/bin/activate && BOOTSTRAP=kafka-0:9092,kafka-1:9092,kafka-2:9092 TOPIC=lab-1-ex python ~/consumer.py'
```
🟣 **MASTER** (terminal trái, producer, sau ~15 giây):
```bash
python producer.py
```
Consumer ở worker nhận đủ 10 message. Cả 10 có thể cùng vào **một** partition (ví dụ toàn `[0]`): message không có key nên librdkafka gom cả lô vào một partition (sticky partitioner). Đây là bình thường, không phải lỗi.

### Cảnh 11 – 2 consumer cùng nhóm (PDF Fig. 9)
Chạy **hai consumer cùng lúc**: một trên worker (qua SSH), một trên master, cùng `group.id = test-group`.

🟠 **WORKER** (terminal phải):
```bash
clear; ssh -t <USER_WORKER>@worker 'hostname; source ~/dissys/bin/activate && BOOTSTRAP=kafka-0:9092,kafka-1:9092,kafka-2:9092 TOPIC=lab-1-ex python ~/consumer.py'
```
🟣 **MASTER** (terminal thứ hai, ở master):
```bash
clear; hostname; python consumer.py
```
Đợi ~20 giây cho hai consumer chia partition, rồi ở terminal thứ ba (master, `source venv`, đã `export TOPIC` và `BOOTSTRAP`) chạy producer **3 lần**, để các lô rơi vào nhiều partition khác nhau:
```bash
python producer.py; python producer.py; python producer.py
```
Mỗi consumer chỉ nhận message của một số partition. Xem nhóm đã chia thế nào:
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group test-group
```

### Cảnh 12 – Dọn (cuối video)
🟣 **MASTER**
```bash
kubectl delete svc web-app; kubectl delete deployment web-app; kubectl get all
```

### Thứ tự tóm tắt
| Cảnh | Nội dung | Máy |
|---|---|---|
| 1 | Thông tin máy | 🟣 🟠 |
| 2 | Swap / SELinux / firewall / kernel | 🟣 🟠 |
| 3 | containerd + công cụ K8s | 🟣 🟠 |
| 4 | Node Ready, pod hệ thống | 🟣 (🟠 kubelet) |
| 5 | Nginx + NodePort + trình duyệt | 🟣 (🟠 curl) |
| 6 | Kafka 2 broker đã deploy | 🟣 |
| 7 | Tạo topic `lab-1-p` (2 partition) | 🟣 |
| 8 | Producer (master) và Consumer (worker), 2 broker | 🟣 🟠 |
| 9 | Nâng lên 3 broker (`kafka-3.yaml`), hosts, kiểm tra quorum | 🟣 |
| 10 | Topic `lab-1-ex` (3 partition, 3 replica), producer (master) và consumer (worker) 3 broker | 🟣 🟠 |
| 11 | 2 consumer cùng nhóm: một ở worker, một ở master (Fig. 9) | 🟣 🟠 |
| 12 | Dọn | 🟣 |

Mẹo: khối nào dài có thể lỗi vì copy xuống dòng; dán thử trước khi quay. Nếu output quá dài (cảnh 6), thêm `| head -40`.

## 3. Báo cáo – dàn ý và chỗ cần ảnh

Mỗi ảnh nên thấy rõ **tên máy trên prompt** (`kras@fedora`, `worker`) và **lệnh + output** cùng khung hình. Mẫu đặt tên ảnh: `img01_nodes.png`, ... Gợi ý chụp: `Print Screen` / `Shift+Print` (GNOME), hoặc `gnome-screenshot -a`.

### Trang bìa
Tên môn (Distributed System – CO3072), Lab 1, tên nhóm, danh sách thành viên + MSSV, ngày.

### Phần 1 – Mô hình & môi trường
Nội dung viết: sơ đồ 2 máy (master Fedora, worker Ubuntu VM), IP, phiên bản K8s v1.34, containerd, Calico v3.26.3, cách VM nối mạng (Bridged).

| Ảnh | Máy | Lệnh chạy để chụp |
|---|---|---|
| **A1** Thông tin máy | master | `hostnamectl; hostname -I` |
| **A2** Thông tin máy | worker | `hostnamectl; hostname -I` |
| **A3** `/etc/hosts` + ping | cả hai | `cat /etc/hosts; ping -c 2 worker` (trên master), `ping -c 2 fedora` (trên worker) |
| **A4** Cài đặt VMware (Bridged) | máy host của worker | chụp cửa sổ *VM → Settings → Network Adapter* thấy **Bridged** |

### Phần 2 – Cấu hình hệ thống (swap, SELinux, firewall, kernel)
Nội dung viết: vì sao phải tắt swap/firewall/SELinux; vì sao cần `overlay`, `br_netfilter`, `ip_forward`; những file đã sửa.

| Ảnh | Máy | Lệnh |
|---|---|---|
| **B1** Swap đã tắt | cả hai | `swapon --show; free -h` (Swap = 0) |
| **B2** SELinux | master | `getenforce; grep ^SELINUX= /etc/selinux/config` |
| **B3** Firewall tắt | master / worker | `systemctl is-enabled firewalld` / `sudo ufw status` |
| **B4** Kernel | cả hai | `lsmod \| grep -E 'overlay\|br_netfilter'; cat /etc/modules-load.d/k8s.conf /etc/sysctl.d/k8s.conf; sysctl net.ipv4.ip_forward` |

### Phần 3 – Cài containerd & Kubernetes
Nội dung viết: các repo đã thêm, `SystemdCgroup = true`, `sandbox_image`.

| Ảnh | Máy | Lệnh |
|---|---|---|
| **C1** Containerd cấu hình | cả hai | `grep -nE 'SystemdCgroup\|sandbox_image' /etc/containerd/config.toml; systemctl is-active containerd` |
| **C2** Phiên bản công cụ | cả hai | `kubeadm version -o short; kubelet --version; kubectl version --client` |

### Phần 4 – Khởi tạo cluster
Nội dung viết: `kubeadm init --control-plane-endpoint=fedora`, join worker, gỡ taint, Calico.

| Ảnh | Máy | Lệnh |
|---|---|---|
| **D1** Kết quả `kubeadm init` (có 2 lệnh join) | master | chụp cuối output của `sudo kubeadm init --control-plane-endpoint=fedora` (**che token/hash** nếu nộp công khai) |
| **D2** Worker join thành công | worker | chụp dòng `This node has joined the cluster` sau `kubeadm join` |
| **D3** Cluster sẵn sàng (PDF Fig. 4) | master | `kubectl get nodes -o wide` |
| **D4** Pod hệ thống (PDF Fig. 3) | master | `kubectl get pods --all-namespaces` (tất cả `1/1 Running`) |

Nếu không kịp chụp D1/D2 lúc cài: có thể lấy lại lệnh bằng `kubeadm token create --print-join-command` (nhưng ảnh "join thành công" thì chỉ có lúc chạy join).

### Phần 5 – Test Nginx (PDF mục 1.3)
Nội dung viết: deployment 2 replicas, NodePort, giải thích mapping `80:3xxxx`.

| Ảnh | Máy | Lệnh |
|---|---|---|
| **E1** Service (PDF Fig. 5) | master | `kubectl get svc web-app` |
| **E2** Pod trải trên 2 node (PDF Fig. 6) | master | `kubectl get pods -o wide` |
| **E3** Trang nginx (PDF Fig. 7) | trình duyệt | mở `http://<IP_MASTER>:<NodePort>`, chụp cả thanh địa chỉ lẫn "Welcome to nginx!" |
| **E4** (tuỳ chọn) từ máy worker | worker | `curl -s http://<IP_MASTER>:<NodePort> \| head` |

### Phần 6 – Triển khai Apache Kafka
Nội dung viết: giải thích 3 thành phần YAML (ConfigMap, headless Service, StatefulSet), StorageClass local-path, vì sao dùng StatefulSet, mỗi node vừa broker vừa controller (KRaft).

| Ảnh | Máy | Lệnh |
|---|---|---|
| **F1** StorageClass | master | `kubectl get storageclass` |
| **F2** Tài nguyên Kafka | master | `kubectl get all,configmap,pvc -n kafka` |
| **F3** Pod Kafka & IP (PDF Fig. 10) | master | `kubectl get pods -n kafka -o wide` (kafka-0 và kafka-1 `1/1 Running`) |
| **F4** Topic | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --describe --bootstrap-server localhost:9092 --topic <TOPIC_NAME>` |
| **F5** `/etc/hosts` có kafka-0/1 | máy chạy client | `grep kafka /etc/hosts` |

### Phần 7 – Producer & Consumer
Nội dung viết: code hai file, cách chạy, ý nghĩa `group.id`, `auto.offset.reset`, partition; giải thích Fig. 8 vs Fig. 9 (1 consumer vs nhiều consumer trong cùng group).

| Ảnh | Máy | Lệnh |
|---|---|---|
| **G1** Venv + thư viện | máy client | `source ~/dissys/bin/activate; python --version; pip show confluent-kafka \| head -3` |
| **G2** Consumer nhận message | terminal 1 | `python consumer.py` – thấy `Received message: Hello Kafka i ... [partition] at offset ...` |
| **G3** Producer gửi message | terminal 2 | `python producer.py` – thấy 10 dòng `Message delivered to ... [partition]` |
| **G4** (khuyến khích) Hai terminal cạnh nhau | màn hình chia đôi | chụp cùng lúc producer + consumer |

### Phần 8 – Mở rộng: scale Kafka lên 3 broker (làm thêm thì điểm cộng, tùy yêu cầu thầy)
Nội dung viết: 3 chỗ sửa trong `kafka-3.yaml` (replicas, hai dòng quorum, có `kafka-2`); vì sao phải `rollout restart`; `ReplicationFactor: 3` + `Isr` đủ 3 broker nghĩa là chịu được 1 broker chết; topic `lab-1-ex` chia 3 partition cho 3 leader; so sánh Fig. 8 (1 consumer) và Fig. 9 (nhiều consumer cùng nhóm).

| Ảnh | Máy | Lệnh |
|---|---|---|
| **H1** 3 pod trên cả 2 node | master | `kubectl get pods -n kafka -o wide` |
| **H2** Cấu hình 3 broker | master | `diff kafka.yaml kafka-3.yaml` (trong `~/Project/DS/lab/lab1/Kafka`) |
| **H3** Quorum đủ 3 voter | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-metadata-quorum.sh --bootstrap-server localhost:9092 describe --status` |
| **H4** Topic 3 partition, 3 replica | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --describe --bootstrap-server localhost:9092 --topic lab-1-ex` |
| **H5** Không partition mất leader | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --unavailable-partitions` (output rỗng) |
| **H6 + H7** Producer và consumer cạnh nhau | master | `python producer.py` và `python consumer.py`, chia đôi màn hình |
| **H8** 2 consumer cùng nhóm (Fig. 9) | master | 3 terminal: `python consumer.py` ×2 rồi `python producer.py` |
| **H9** (tuỳ chọn) Nhóm consumer | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group test-group` |

#### Các figure sẽ điền vào báo cáo (đánh số và chú thích)
Đặt ảnh vào đúng chỗ, mỗi ảnh có chú thích `Hình N: ...`:

| Figure | Ảnh | Chú thích gợi ý | Đặt ở |
|---|---|---|---|
| Hình 1 | A3 | Hai máy ping nhau bằng hostname `fedora` và `worker` | Phần 1 |
| Hình 2 | B1, B2, B3 | Swap tắt, SELinux Permissive, firewall tắt | Phần 2 |
| Hình 3 | D3 | `kubectl get nodes`, 2 node Ready (PDF Fig. 4) | Phần 4 |
| Hình 4 | D4 | `kubectl get pods --all-namespaces`, tất cả Running (PDF Fig. 3) | Phần 4 |
| Hình 5 | E1 | `kubectl get svc web-app`, NodePort | Phần 5 |
| Hình 6 | E2 | `kubectl get pods -o wide`, 2 pod trên 2 node | Phần 5 |
| Hình 7 | E3 | Trang "Welcome to nginx!" | Phần 5 |
| Hình 8 | F3 | `kubectl get pods -n kafka -o wide` (PDF Fig. 10) | Phần 6 |
| Hình 9 | F4 | Topic: partition và leader | Phần 6 |
| Hình 10 | G2, G3 | Producer gửi, consumer nhận message | Phần 7 |
| Hình 11 | H1 | 3 broker chạy trên 2 node | Phần 8 |
| Hình 12 | H3 | Quorum KRaft có 3 voter | Phần 8 |
| Hình 13 | H4, H5 | Topic `lab-1-ex`: 3 partition, 3 replica, không partition mất leader | Phần 8 |
| Hình 14 | H6 + H7 | Producer và consumer với cụm 3 broker | Phần 8 |
| Hình 15 | H8 | 2 consumer cùng nhóm chia partition (PDF Fig. 9) | Phần 8 |
| Hình 16 | log `kafka-1` + `calico-node` 0/1 → 1/1 | Sự cố mạng pod do IP worker đổi và cách sửa | Phần 9 |

### Phần 9 – Khó khăn & cách giải quyết
Liệt kê lỗi thực tế gặp và cách sửa. Rất nên có phần này. Các lỗi đã gặp trong quá trình làm:
- VM để NAT nên Fedora không ping được → đổi **Bridged Adapter** trong VirtualBox.
- Swap/ZRAM chưa tắt, `kubeadm init` báo lỗi.
- `kubeadm init`/`join` báo port 10250 đang dùng và file đã tồn tại do cluster cũ còn sót → `kubeadm reset` rồi làm lại.
- Mở `/etc/hosts` bằng nano không `sudo` → `Permission denied`.
- `/etc/hosts` sai IP pod → `Failed to connect to broker ... Invalid argument`.
- **Mạng pod hỏng do IP worker đổi** (DHCP): log `kafka-1` có `UnknownHostException`, `calico-node` `0/1`, `__consumer_offsets` có partition `Leader: none`, consumer không nhận message. Sửa bằng restart `calico-node` và đặt IP cố định (ảnh Hình 16; chi tiết ở `instruction.md` mục 5.9).

### Phần 10 – Kết luận & phụ lục
Rút ra gì; phụ lục: `kafka.yaml`, `producer.py`, `consumer.py`, các file cấu hình đã sửa.

## 4. Quy tắc ảnh & bảo mật khi nộp

- Ảnh phải thấy **lệnh và kết quả** trong cùng ảnh; không cắt mất prompt.
- Token/hash trong lệnh `kubeadm join` là bí mật tạm thời → **che đi** hoặc để token đã hết hạn; không đẩy lên repo công khai.
- Đừng đăng token GitHub (`gho_...`) hay mật khẩu vào ảnh/báo cáo.
- Không nộp file `recover.md` (hướng dẫn riêng của bạn cho Fedora, không thuộc yêu cầu lab).

## 5. Checklist trước khi nộp

- [ ] Cluster còn chạy tốt tại thời điểm quay/chụp (`kubectl get nodes` Ready)
- [ ] Có đủ ảnh A1 → G3 (ít nhất các ảnh PDF đã chỉ: Fig. 3, 4, 5, 6, 7, 10)
- [ ] Báo cáo có bìa, tên thành viên, mô tả từng phần, phần khó khăn, kết luận
- [ ] Video có cả master + worker, nginx, Kafka pod, producer/consumer
- [ ] Đã che token/hash/thông tin nhạy cảm
- [ ] Định dạng và hạn nộp đúng yêu cầu của thầy
