# LAB 1 – KUBERNETES + APACHE KAFKA: HƯỚNG DẪN TỰ THỰC HIỆN

Dựa theo `Distributed_System__Lab_1.pdf` (PDF viết cho Ubuntu, nên Fedora có chỗ lệnh khác).
Dọn dẹp sau khi làm xong: xem `recover.md`.

## Cách đọc file này

Mỗi bước đều ghi rõ **chạy trên máy nào**:

| Nhãn | Máy | Hệ điều hành | Hostname | Package manager |
|---|---|---|---|---|
| 🟣 **[MASTER – FEDORA]** | máy của bạn (máy thật) | Fedora | `fedora` | `dnf` |
| 🟠 **[WORKER – UBUNTU]** | máy của bạn bạn (VMware) | Ubuntu Server 24.04 | `worker` | `apt` |
| 🟢 **[CẢ HAI]** | cả hai máy | – | – | – |

Ký hiệu dùng xuyên suốt (điền giá trị thật vào, **ghi ra giấy**):

| Ký hiệu | Giá trị |
|---|---|
| `<MASTER_NAME>` | `fedora` |
| `<WORKER_NAME>` | `worker` |
| `<IP_MASTER>` | IP máy Fedora (lấy bằng `hostname -I`) |
| `<IP_WORKER>` | IP máy Ubuntu VM (lấy bằng `hostname -I` trong VM) |

---

## 0. Chuẩn bị – QUAN TRỌNG (đặc biệt cho VMware)

Hai máy phải **ping thấy nhau** thì cluster mới chạy. Máy worker là VM nên cần chú ý mạng.

### 0.1 Cấu hình VM của bạn bạn (🟠 WORKER)

Trong VMware: *VM → Settings*
- **Network Adapter → Bridged** (tick *Replicate physical network connection state* nếu là laptop). **Không dùng NAT**: NAT làm VM nằm mạng ảo riêng, máy Fedora không thấy được VM.
- Nếu máy bạn bạn có nhiều card mạng (Wi-Fi + LAN) → *Edit → Virtual Network Editor → Change Settings* → chọn `VMnet0` bridge đúng card mạng đang dùng (không để `Automatic`).
- RAM ≥ 2GB, CPU ≥ 2 core, ổ cứng ≥ 20GB.

### 0.2 Hai máy cùng mạng
- Cùng Wi-Fi/LAN (vd cùng `192.168.1.x`) **hoặc** dùng VPN LAN (ZeroTier/Tailscale) nếu khác mạng.
- Lấy IP: chạy `hostname -I` trên mỗi máy → điền `<IP_MASTER>`, `<IP_WORKER>`.
- Kiểm tra (từ cả hai phía):
```bash
ping -c 3 <IP_WORKER>      # chạy trên Fedora
ping -c 3 <IP_MASTER>      # chạy trong VM Ubuntu
```
Không ping được → dừng, sửa mạng trước (xem bảng lỗi ở mục 7).

### 0.3 IP không được đổi
IP đổi giữa chừng = cluster hỏng (PDF cảnh báo). Cách tránh:
- Đặt **IP tĩnh/DHCP reservation** trên router cho 2 máy, **hoặc** không tắt mạng/đổi Wi-Fi trong lúc làm.
- Nếu lỡ đổi → reset ở mục 7.1 rồi làm lại từ bước 3.1.

### 0.4 Gợi ý: SSH cho tiện
Bạn bạn có thể bật SSH để hai người cùng thao tác/copy lệnh join: `sudo apt install openssh-server -y` (🟠). Không bắt buộc.

---

## 1. Cấu hình hệ thống – làm trên TỪNG máy

Làm đủ các bước 1.1 → 1.9 trên **cả hai máy** (mỗi bước có lệnh riêng cho từng máy).
**Sau bước 1.9 phải reboot.**

### 1.1 Tắt swap (kubelet không chạy khi còn swap)

🟣 **[MASTER – FEDORA]** – Fedora dùng ZRAM làm swap:
```bash
sudo swapoff -a
sudo touch /etc/systemd/zram-generator.conf      # file rỗng = tắt zram-generator
sudo systemctl stop systemd-zram-setup@zram0.service
```
(Sau lab, `recover.md` mục 3 sẽ khôi phục lại ZRAM 8GB.)

🟠 **[WORKER – UBUNTU]** – Ubuntu dùng file swap trong `/etc/fstab`:
```bash
sudo nano /etc/fstab
# thêm # đầu dòng swap:   #/swap.img   none   swap   sw   0   0
sudo swapoff -a
```

🟢 Kiểm tra cả hai: `swapon --show` → **không in ra gì** là đạt.

### 1.2 Chuyển SELinux sang Permissive

🟣 **[MASTER – FEDORA]** (bắt buộc). PDF ghi `disabled`, nhưng `permissive` là đủ để Kubernetes chạy và dễ khôi phục hơn (không cần reboot khi dọn lab):
```bash
sudo nano /etc/selinux/config          # đổi dòng thành:  SELINUX=permissive
sudo setenforce 0                      # có hiệu lực ngay, không cần reboot
getenforce                             # phải ra Permissive
grep ^SELINUX= /etc/selinux/config     # phải ra SELINUX=permissive
```
Phải sửa file config; nếu chỉ chạy `setenforce 0` thì sau lần reboot ở bước 1.9 máy quay về `Enforcing` và có thể làm hỏng cluster.

🟠 **[WORKER – UBUNTU]**: Ubuntu mặc định **không có SELinux → bỏ qua bước này**.

### 1.3 Tắt firewall

🟣 **[MASTER – FEDORA]** (firewalld):
```bash
sudo systemctl disable --now firewalld
```

🟠 **[WORKER – UBUNTU]** (ufw):
```bash
sudo ufw disable
sudo systemctl disable ufw.service
```

### 1.4 Đặt hostname

🟣 **[MASTER – FEDORA]**: hostname hiện đã là `fedora`, nếu chưa thì:
```bash
sudo hostnamectl set-hostname fedora
```

🟠 **[WORKER – UBUNTU]**:
```bash
sudo hostnamectl set-hostname worker
```
Đóng terminal, mở lại → prompt hiện `worker`. Hai máy **không được trùng hostname**.

### 1.5 Map hostname ↔ IP trong `/etc/hosts`

🟢 **[CẢ HAI]** – mở bằng `sudo nano /etc/hosts` và **thêm đúng 2 dòng giống nhau** ở cả hai máy:
```text
<IP_MASTER> fedora
<IP_WORKER> worker
```
Ví dụ: `192.168.1.10 fedora` và `192.168.1.20 worker`.

Kiểm tra: `ping -c 1 fedora` và `ping -c 1 worker` chạy trên **cả hai máy**.

> Bước này cực quan trọng: worker join bằng tên `fedora:6443`, nên VM Ubuntu **phải phân giải được `fedora`**.

### 1.6 Module kernel + sysctl cho mạng K8s

🟢 **[CẢ HAI]** – lệnh giống nhau:
```bash
sudo tee /etc/modules-load.d/k8s.conf <<EOF
overlay
br_netfilter
EOF

sudo tee /etc/sysctl.d/k8s.conf <<EOF
net.bridge.bridge-nf-call-iptables  = 1
net.ipv4.ip_forward                 = 1
net.bridge.bridge-nf-call-ip6tables = 1
EOF

sudo modprobe overlay
sudo modprobe br_netfilter
sudo sysctl --system
```
Kiểm tra: `lsmod | grep br_netfilter` có dòng, và `sysctl net.ipv4.ip_forward` ra `= 1`.

### 1.7 Thêm repository containerd và Kubernetes

🟣 **[MASTER – FEDORA]**:
```bash
sudo dnf install -y dnf-plugins-core
sudo dnf config-manager addrepo --from-repofile=https://download.docker.com/linux/fedora/docker-ce.repo

sudo tee /etc/yum.repos.d/kubernetes.repo <<EOF
[kubernetes]
name=Kubernetes
baseurl=https://pkgs.k8s.io/core:/stable:/v1.34/rpm/
enabled=1
gpgcheck=1
gpgkey=https://pkgs.k8s.io/core:/stable:/v1.34/rpm/repodata/repomd.xml.key
EOF

sudo dnf makecache
```

🟠 **[WORKER – UBUNTU]** (đúng như PDF trang 4):
```bash
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
  https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://pkgs.k8s.io/core:/stable:/v1.34/deb/Release.key | sudo gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg
echo "deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.34/deb/ /" | sudo tee /etc/apt/sources.list.d/kubernetes.list

sudo apt update -y
```

### 1.8 Cài và cấu hình containerd

🟣 **[MASTER – FEDORA]**:
```bash
sudo dnf install -y containerd.io
```
🟠 **[WORKER – UBUNTU]**:
```bash
sudo apt install containerd.io -y
```

🟢 **[CẢ HAI]** – sinh file cấu hình mặc định và bật service:
```bash
sudo containerd config default | sudo tee /etc/containerd/config.toml > /dev/null
sudo systemctl enable containerd
```
Sửa file `sudo nano /etc/containerd/config.toml` (dùng `Ctrl+W` để tìm), đổi **đúng 2 giá trị**:
```toml
sandbox_image = "registry.k8s.io/pause:3.10.1"
SystemdCgroup = true            # mặc định là false → đổi thành true
```
Rồi: `sudo systemctl restart containerd`

### 1.9 Cài kubelet, kubeadm, kubectl rồi REBOOT

🟣 **[MASTER – FEDORA]**:
```bash
sudo dnf install -y kubelet kubeadm kubectl
sudo systemctl enable kubelet
sudo reboot
```
🟠 **[WORKER – UBUNTU]**:
```bash
sudo apt install kubelet kubeadm kubectl -y
sudo systemctl enable kubelet
sudo reboot
```
(kubelet sẽ tự restart liên tục tới khi init/join – bình thường.)

Sau reboot kiểm tra lại: `swapon --show` (rỗng), `getenforce` trên Fedora (phải là Permissive), `ping` hai chiều còn OK, `/etc/hosts` còn nguyên.

---

## 2. (Chỉ Fedora) Chặn NetworkManager phá card mạng của Calico

🟣 **[MASTER – FEDORA]** – Fedora dùng NetworkManager, có thể can thiệp vào interface `cali*`, `tunl0`, `vxlan.calico` làm mất mạng pod. Tạo file:
```bash
sudo tee /etc/NetworkManager/conf.d/calico.conf <<EOF
[keyfile]
unmanaged-devices=interface-name:cali*;interface-name:tunl*;interface-name:vxlan.calico
EOF
sudo systemctl reload NetworkManager
```
🟠 Ubuntu Server không cần bước này.

---

## 3. Khởi tạo cluster

### 3.1 🟣 **[MASTER – FEDORA]** – `kubeadm init`
Chờ 1–3 phút:
```bash
sudo kubeadm init --control-plane-endpoint=fedora
```
Cuối output có 2 lệnh `kubeadm join`:
- Lệnh có `--control-plane` → dành cho master phụ, **bỏ qua**.
- Lệnh dưới "…join any number of worker nodes…" → **copy gửi cho bạn bạn** (qua chat). Dạng:
```text
kubeadm join fedora:6443 --token xxxxxx.xxxxxxxx \
    --discovery-token-ca-cert-hash sha256:xxxxxxxx...
```
Lấy lại lệnh này bất cứ lúc nào (token hết hạn sau 24h):
```bash
sudo kubeadm token create --print-join-command
```

### 3.2 🟣 **[MASTER – FEDORA]** – dùng `kubectl` được
```bash
mkdir -p $HOME/.kube
sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config
sudo chown $(id -u):$(id -g) $HOME/.kube/config
kubectl get nodes          # lúc này master còn NotReady, bình thường
```

### 3.3 🟣 **[MASTER – FEDORA]** – cho master chạy pod như worker
```bash
kubectl taint nodes fedora node-role.kubernetes.io/control-plane:NoSchedule-
```

### 3.4 🟣 **[MASTER – FEDORA]** – cài mạng Calico
```bash
kubectl apply -f https://raw.githubusercontent.com/projectcalico/calico/v3.26.3/manifests/calico.yaml
```

### 3.5 🟠 **[WORKER – UBUNTU]** – join vào cluster
Xác nhận trước: `ping -c 1 fedora` phải được, và `nc -zv fedora 6443` phải `succeeded` (nếu fail → firewall master chưa tắt hoặc mạng VM sai).

Dán lệnh join bạn nhận từ master, thêm `sudo`:
```bash
sudo kubeadm join fedora:6443 --token <TOKEN> \
    --discovery-token-ca-cert-hash sha256:<HASH>
```
Thấy `This node has joined the cluster` là thành công.

### 3.6 🟣 **[MASTER – FEDORA]** – kiểm tra
```bash
kubectl label node worker node-role.kubernetes.io/worker=worker    # tùy chọn: hiện nhãn
kubectl get nodes
kubectl get pods --all-namespaces
```
Theo dõi: `kubectl get pods -A -w`. Đạt khi cả 2 node `Ready` và mọi pod (`calico-*`, `coredns-*`, `etcd`, `kube-*`) là `1/1 Running`. Có thể mất 2–5 phút.

📸 Chụp 2 lệnh `get nodes`, `get pods -A` cho báo cáo (PDF Figure 3, 4).

---

## 4. Test bằng Nginx

🟣 **[MASTER – FEDORA]**:
```bash
kubectl create deployment web-app --image nginx --replicas 2
kubectl expose deployment web-app --type NodePort --port 80

kubectl get svc web-app          # cột PORT(S) dạng 80:3xxxx/TCP → 3xxxx là NodePort
kubectl get pods -o wide         # 2 pod, một ở fedora, một ở worker
```
Mở trình duyệt (máy Fedora hoặc máy bạn bạn): `http://<IP_MASTER>:<NodePort>` → thấy **Welcome to nginx!**

📸 Chụp: `get svc`, `get pods -o wide`, trang nginx (Figure 5, 6, 7).

Dọn (tùy chọn): `kubectl delete svc web-app && kubectl delete deployment web-app`

---

## 5. Kafka trên Kubernetes

Tất cả lệnh `kubectl` trong mục này chạy trên 🟣 **[MASTER – FEDORA]**.

### 5.1 StorageClass `local-path`
```bash
kubectl apply -f https://raw.githubusercontent.com/rancher/local-path-provisioner/master/deploy/local-path-storage.yaml
kubectl get storageclass         # phải thấy local-path
```

### 5.2 Namespace
```bash
kubectl create namespace kafka
```

### 5.3 Deploy Kafka bằng file YAML của thầy
File YAML nằm ở PDF trang 7–8 (thầy cho sẵn, **không sửa**). Lưu nội dung thành `kafka.yaml`. File gồm 3 phần:
- **ConfigMap** `kafka-config`: cấu hình chung `base.properties`.
- **Headless Service** `kafka-service`: tạo DNS cố định `kafka-0.kafka-service.kafka.svc.cluster.local`, `kafka-1...`.
- **StatefulSet** `kafka` (2 replicas): tên pod cố định, mỗi pod có ổ lưu trữ 10Gi riêng.

Lưu ý khi copy từ PDF: dễ hỏng thụt lề hoặc dòng bị ngắt. Kiểm tra trước khi apply:
```bash
kubectl apply --dry-run=client -f kafka.yaml
```
Deploy:
```bash
kubectl apply -f kafka.yaml
kubectl get pods -n kafka -w       # chờ kafka-0, kafka-1 đều 1/1 Running
kubectl get pvc -n kafka           # 2 PVC phải Bound
kubectl logs kafka-0 -n kafka      # xem log nếu pod lỗi
```

### 5.4 Tạo topic
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh \
  --create --bootstrap-server localhost:9092 --topic <TOPIC_NAME>

kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh \
  --describe --bootstrap-server localhost:9092 --topic <TOPIC_NAME>
```

### 5.5 Cho Python client kết nối được Kafka
Lấy IP pod:
```bash
kubectl get pods -n kafka -o wide
```
Thêm vào `/etc/hosts` của **máy sẽ chạy producer/consumer** (Fedora, và máy Ubuntu nếu bạn bạn cũng muốn chạy):
```text
<POD_KAFKA_0_IP> kafka-0 kafka-0.kafka-service.kafka.svc.cluster.local
<POD_KAFKA_1_IP> kafka-1 kafka-1.kafka-service.kafka.svc.cluster.local
```
IP pod đổi khi pod bị tạo lại → phải cập nhật.

> Chạy client trên **Fedora (master)** là chắc nhất, vì máy master là node trong cluster và có route tới IP pod (qua Calico). Máy ngoài cluster thường không tới được IP pod.

### 5.6 Môi trường Python và chạy thử producer/consumer

🟣 **[MASTER – FEDORA]** (PDF dùng PPA của Ubuntu, Fedora không có PPA):
```bash
sudo dnf install -y python3.10          # nếu không có gói này, dùng python3 sẵn có
python3.10 -m venv $HOME/dissys         # hoặc: python3 -m venv $HOME/dissys
source $HOME/dissys/bin/activate        # chạy lại mỗi lần mở terminal mới
pip install --upgrade pip
pip install confluent_kafka
```
🟠 **[WORKER – UBUNTU]** (nếu cần chạy client; đúng như PDF):
```bash
sudo apt install -y software-properties-common
sudo add-apt-repository ppa:deadsnakes/ppa -y
sudo apt update
sudo apt install python3.10 python3.10-venv
python3.10 -m venv $HOME/dissys
source $HOME/dissys/bin/activate
pip install --upgrade pip
pip install confluent_kafka
```
Không chạy venv bằng root.

Viết 2 file theo code trong PDF trang 9, thay `<TOPIC_NAME>` bằng tên topic đã tạo:
- `consumer.py`: `bootstrap.servers = 'kafka-0:9092,kafka-1:9092'`, `group.id = 'test-group'`, `auto.offset.reset = 'earliest'`, vòng lặp `poll(1.0)` in message.
- `producer.py`: gửi 10 message `Hello Kafka {i}`, callback `delivery_report`, cuối cùng `flush()`.

Mở **2 terminal** (cả hai đã `source $HOME/dissys/bin/activate`):
```bash
python consumer.py       # terminal 1, để chạy
python producer.py       # terminal 2
```
Đạt khi producer in `Message delivered to <topic> [partition]` 10 lần và consumer in `Received message: Hello Kafka i ... at offset ...`. Thoát consumer: `Ctrl+C`.

📸 Chụp `get pods -n kafka -o wide` và output cả 2 terminal.

### 5.7 (Mở rộng) Scale lên 3 broker

Làm trên bản sao `kafka-3.yaml` để giữ nguyên file gốc của thầy (`cp kafka.yaml kafka-3.yaml`).

**1. Sửa 3 chỗ trong `kafka-3.yaml`:**
- `replicas: 2` đổi thành `replicas: 3`.
- Thêm `kafka-2` vào 2 dòng quorum trong ConfigMap:
```text
controller.quorum.bootstrap.servers=kafka-0.kafka-service.kafka.svc.cluster.local:9093,kafka-1.kafka-service.kafka.svc.cluster.local:9093,kafka-2.kafka-service.kafka.svc.cluster.local:9093
controller.quorum.voters=0@kafka-0.kafka-service.kafka.svc.cluster.local:9093,1@kafka-1.kafka-service.kafka.svc.cluster.local:9093,2@kafka-2.kafka-service.kafka.svc.cluster.local:9093
```

**2. Apply rồi restart để các broker cũ nhận quorum mới:**
```bash
kubectl apply --dry-run=client -f kafka-3.yaml
kubectl apply -f kafka-3.yaml
kubectl rollout restart statefulset kafka -n kafka
kubectl get pods -n kafka -o wide -w        # chờ cả 3 pod 1/1 Running
```

**3. Cập nhật client:** lấy IP 3 pod, sửa `/etc/hosts` (đủ `kafka-0`, `kafka-1`, `kafka-2`, IP đổi sau khi restart), và đổi `bootstrap.servers` trong `producer.py`, `consumer.py` thành `'kafka-0:9092,kafka-1:9092,kafka-2:9092'`.

**4. Tạo topic 3 partition, 3 replica:**
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh \
  --create --bootstrap-server localhost:9092 --topic lab-1-ex --partitions 3 --replication-factor 3
```

**5. Kiểm tra cluster khỏe (phải làm trước khi test client):**
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh \
  --bootstrap-server localhost:9092 --describe --unavailable-partitions   # không in dòng nào
```
Có dòng `Leader: none` nghĩa là một broker chưa gia nhập cụm. Xem 5.9 bên dưới.

**6. Chạy producer/consumer với topic `lab-1-ex`** (trong `.py` đổi tên topic cho khớp): chạy `consumer.py` trước, `producer.py` sau. Producer phải in `[0]`, `[1]`, `[2]`.

**7. Thử nhiều consumer cùng nhóm (PDF Fig. 9):** mở 2 terminal chạy `python consumer.py` (cùng `group.id = test-group`) rồi chạy `python producer.py`. Mỗi consumer chỉ nhận message của một số partition.

#### Ảnh cần chụp cho phần mở rộng
| Ảnh | Chứng minh | Máy | Lệnh |
|---|---|---|---|
| **H1** | 3 pod chạy trên cả 2 node | master | `kubectl get pods -n kafka -o wide` |
| **H2** | Đã sửa cấu hình thành 3 broker | master | `diff kafka.yaml kafka-3.yaml` (chạy trong `~/Project/DS/lab/lab1`) |
| **H3** | Quorum KRaft có đủ 3 voter | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-metadata-quorum.sh --bootstrap-server localhost:9092 describe --status` |
| **H4** | Topic 3 partition, 3 replica, leader chia đều, `Isr` đủ 3 | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --describe --bootstrap-server localhost:9092 --topic lab-1-ex` |
| **H5** | Không partition nào mất leader | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --unavailable-partitions` (output rỗng) |
| **H6** | Producer gửi vào nhiều partition | master | `python producer.py` (thấy `[0]`, `[1]`, `[2]`) |
| **H7** | Consumer nhận message | master | `python consumer.py` (chụp cạnh H6 trong cùng một ảnh) |
| **H8** | 2 consumer cùng nhóm chia partition (Fig. 9) | master | 3 terminal: `python consumer.py` ×2 rồi `python producer.py`, chụp cả 3 |
| **H9** (tuỳ chọn) | Nhóm consumer và cách chia partition | master | `kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group test-group` |

#### 5.9 Sự cố thực tế khi scale: `kafka-1` Running nhưng consumer không nhận
Triệu chứng: producer gửi được, consumer im lặng, `kafka-consumer-groups.sh` treo. Nguyên nhân gặp thực tế:
1. `kubectl describe` topic `__consumer_offsets` có nhiều partition `Leader: none` (do broker 1 không gia nhập cụm).
2. `kubectl logs kafka-1 -n kafka` có `java.net.UnknownHostException: kafka-2.kafka-service...`: pod trên worker không phân giải được DNS các pod ở master, nghĩa là **mạng pod giữa 2 node (Calico) bị hỏng**.
3. `kubectl get pods -n kube-system -o wide | grep calico` thấy `calico-node` **0/1**, và IP node của worker trong pod `calico-node` khác IP hiện tại. Nguyên nhân: **IP của worker đổi** (DHCP).

Cách sửa:
```bash
kubectl delete pod -n kube-system -l k8s-app=calico-node        # Calico nhận lại IP mới
kubectl get pods -n kube-system -o wide -w | grep calico         # chờ 1/1
grep -E 'fedora|worker' /etc/hosts                               # kiểm tra IP trong hosts của cả hai máy
kubectl delete pod kafka-1 -n kafka                              # chạy lại broker 1, cập nhật /etc/hosts IP mới
```
Để không lặp lại: đặt **DHCP reservation** trên router (hoặc IP tĩnh bằng netplan trong VM) cho cả hai máy. 📸 Hai ảnh nên chụp cho báo cáo (phần "Khó khăn"): log `UnknownHostException` của `kafka-1` và `kubectl get pods -n kube-system` lúc `calico-node` `0/1`, rồi sau khi sửa `1/1`.

### 5.8 Xóa Kafka hoàn toàn
```bash
kubectl delete configmap kafka-config -n kafka
kubectl delete service kafka-service -n kafka
kubectl delete statefulset kafka -n kafka
kubectl delete pvc -l app=kafka -n kafka
```
PVC không tự xóa theo StatefulSet; dữ liệu cũ còn sẽ gây lỗi khi dựng lại.

---

## 6. Nộp bài

Làm theo nhóm, nộp **báo cáo viết** và **video demo** (không cần thuyết trình trực tiếp). Quay/chụp các bằng chứng đã đánh dấu 📸.

---

## 7. Xử lý sự cố & Reset

### 7.1 Reset cluster (IP đổi, cluster hỏng)
Chạy trên **CẢ HAI máy** (🟣 và 🟠, lệnh giống nhau):
```bash
sudo kubeadm reset -f
sudo rm -rf /etc/kubernetes
sudo rm -rf /var/lib/etcd
sudo rm -rf /var/lib/kubelet/*
sudo rm -rf /etc/cni/net.d
sudo rm -rf $HOME/.kube
sudo reboot
```
Sau reboot: cập nhật `/etc/hosts` nếu IP đổi, rồi làm lại từ **bước 3.1** (master init → lấy lệnh join mới → worker join).

### 7.2 Bảng lỗi thường gặp

| Triệu chứng | Máy | Nguyên nhân / cách xử lý |
|---|---|---|
| Hai máy ping không được | cả hai | VM đang để NAT → đổi **Bridged** (0.1); khác mạng |
| `kubeadm init` báo swap | 🟣/🟠 | chưa tắt swap/ZRAM (1.1) |
| `kubeadm init` báo thiếu `bridge-nf-call-iptables` / `ip_forward` | cả hai | bỏ bước 1.6 hoặc chưa reboot |
| `kubeadm join` timeout / `connection refused fedora:6443` | 🟠 | `/etc/hosts` thiếu `fedora`; firewalld chưa tắt trên Fedora; VM không cùng mạng |
| `kubeadm join` báo token invalid/expired | 🟠 | chạy lại `kubeadm token create --print-join-command` trên master |
| Node `NotReady` | cả hai | Calico chưa Running; hoặc `SystemdCgroup` chưa `true` (1.8) |
| Pod Calico `CrashLoopBackOff` trên một node | cả hai | NetworkManager phá card (bước 2); hoặc 2 máy không thông UDP/IP-in-IP |
| Pod `Pending` | 🟣 | chưa gỡ taint master (3.3) hoặc worker chưa join |
| `kubectl` báo `localhost:8080` / connection refused | 🟣 | chưa copy `admin.conf` (3.2), hoặc kubelet chưa lên sau reboot |
| Kafka pod `Pending` | 🟣 | chưa có StorageClass `local-path` (5.1) |
| Kafka pod `CrashLoopBackOff` | 🟣 | xem `kubectl logs`; thường do PVC cũ còn dữ liệu (xóa theo 5.8) hoặc YAML sai thụt lề |
| Python không connect được Kafka | 🟣 | thiếu/sai `/etc/hosts` kafka-0/1 (5.5), IP pod đã đổi |
| Không vào được nginx | khác | sai NodePort, firewall chưa tắt, trình duyệt khác mạng |

---

## Checklist nhanh

**Cả hai máy**
- [ ] Mạng thông nhau (VM = Bridged), IP không đổi
- [ ] Tắt swap, firewall; (Fedora) SELinux = Permissive
- [ ] Hostname: `fedora` / `worker`; `/etc/hosts` có cả 2 dòng ở cả hai máy
- [ ] modules + sysctl; repo; containerd (`SystemdCgroup = true`); kubelet/kubeadm/kubectl; reboot

**Master (Fedora)**
- [ ] Cấu hình NetworkManager cho Calico
- [ ] `kubeadm init`, `.kube/config`, gỡ taint, Calico
- [ ] Gửi lệnh join cho bạn

**Worker (Ubuntu VM)**
- [ ] `kubeadm join`

**Kiểm tra**
- [ ] `kubectl get nodes`: 2 node Ready; pod hệ thống Running
- [ ] Nginx 2 replica truy cập qua NodePort
- [ ] local-path + namespace `kafka` + `kafka.yaml` → 2 pod Running
- [ ] Topic; `/etc/hosts` kafka-0/1; venv Python; producer ↔ consumer chạy được
