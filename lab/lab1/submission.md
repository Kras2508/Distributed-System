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

#### Bước A – Lấy quyền SSH vào VM worker (làm một lần)
🟠 **WORKER** – bạn của bạn làm trong VM Ubuntu rồi gửi cho bạn **username**, **IP** và **mật khẩu** (hoặc public key):
```bash
sudo apt install openssh-server -y
sudo systemctl enable --now ssh
whoami; hostname -I
```
🟣 **MASTER** – bạn tự làm trên máy mình. Thay `<USER_WORKER>` bằng username bạn nhận được.

Cách 1 – đăng nhập bằng mật khẩu (đơn giản nhất): bỏ qua, ở cảnh 1 bạn chỉ cần nhập mật khẩu.

Cách 2 – đăng nhập bằng SSH key (không phải gõ mật khẩu trong video):
```bash
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N ""      # bỏ qua nếu đã có key
ssh-copy-id <USER_WORKER>@worker                       # nhập mật khẩu worker một lần duy nhất
```

Lần đầu SSH sẽ hỏi `Are you sure you want to continue connecting (yes/no)?` – hãy kết nối thử **trước khi quay** để gõ `yes`, tránh hiện hộp thoại này trong video:
```bash
ssh <USER_WORKER>@worker hostname
```

#### Bước B – Chạy thử mọi thứ trước khi quay (smoke test)
Dán lần lượt trên 🟣 **MASTER**; mục nào lỗi thì sửa xong mới quay.
```bash
# 1. Mạng và SSH
ping -c 2 worker
ssh <USER_WORKER>@worker 'hostname; hostname -I'

# 2. Cluster
kubectl get nodes
kubectl get pods -A | grep -v Running            # chỉ in dòng tiêu đề = mọi pod đều Running

# 3. Kafka
kubectl get pods -n kafka
grep kafka /etc/hosts                             # phải có kafka-0 và kafka-1

# 4. Python client
ls $HOME/dissys/bin/activate
source $HOME/dissys/bin/activate && python -c "import confluent_kafka; print(confluent_kafka.version())"

# 5. Nginx chưa tồn tại (cảnh 5 sẽ tạo mới)
kubectl get deployment web-app                    # mong đợi: NotFound. Nếu đang có thì xóa:
# kubectl delete svc web-app; kubectl delete deployment web-app
```
Thử `producer.py`/`consumer.py` bằng **topic tạm** để không làm bẩn topic quay video (thay `<THƯ_MỤC_CHỨA_FILE_PY>`):
```bash
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --create --bootstrap-server localhost:9092 --topic smoke-test
cd <THƯ_MỤC_CHỨA_FILE_PY>
# đặt topic = smoke-test trong producer.py/consumer.py, chạy consumer.py ở terminal 1, producer.py ở terminal 2, thấy 10 message là OK
kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --delete --bootstrap-server localhost:9092 --topic smoke-test
```
Rồi **đổi lại tên topic** trong 2 file `.py` thành topic dùng khi quay (`test-topic`).

Thử các lệnh cần `sudo` trên worker một lần (qua SSH, `-t` để nhập được mật khẩu sudo):
```bash
ssh -t <USER_WORKER>@worker 'sudo ufw status; sudo systemctl status kubelet --no-pager | head -3'
```

#### Bước C – Bố cục màn hình và quay
- Cluster và Kafka đã chạy xong, 2 node `Ready`, 2 pod kafka `Running`.
- **2 terminal cạnh nhau**: trái là 🟣 master, phải là 🟠 worker (cửa sổ phải sẽ SSH vào VM ở cảnh 1). Font ≥ 16pt.
- Mỗi terminal gõ sẵn: `clear`. Quay bằng OBS hoặc `Ctrl+Alt+Shift+R`.
- Điền trước biến này ở terminal 🟣 master (một lần, trước khi quay):
```bash
TOPIC=test-topic
```
- Giữa các cảnh dừng ~3 giây cho thầy đọc output, rồi `clear`.
- Mật khẩu khi gõ không hiện ra chữ nào, nhưng nên **che hoặc dùng SSH key** để khỏi lộ trong lúc quay.

### Cảnh 1 – Mở 2 bên và thông tin hai máy
**Bước đầu tiên trong video:** ở terminal bên phải, SSH vào worker rồi nhập mật khẩu (hoặc tự vào luôn nếu đã `ssh-copy-id`). Sau lệnh này, terminal phải **chính là máy worker**: prompt đổi thành `<USER_WORKER>@worker`.
🟣 **MASTER** (terminal phải, dùng để mở worker)
```bash
ssh <USER_WORKER>@worker
```
🟠 **WORKER** (ngay sau khi đăng nhập, ở terminal phải) – nhập mật khẩu sudo một lần để cảnh 2 và 4 không bị hỏi lại (nhớ khoảng 15 phút):
```bash
sudo -v
```
Sau đó chạy thông tin hai máy:

🟣 **MASTER** (terminal trái)
```bash
clear; hostname; hostname -I; cat /etc/hosts
```
🟠 **WORKER** (terminal phải)
```bash
clear; hostname; hostname -I; cat /etc/hosts
```
Nếu gap giữa các cảnh quá 15 phút và `sudo` hỏi lại mật khẩu thì chạy lại `sudo -v` trước khi qua cảnh tiếp.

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

### Cảnh 6 – Kafka đã deploy
🟣 **MASTER**
```bash
clear; kubectl get storageclass; kubectl get all,configmap,pvc -n kafka; kubectl get pods -n kafka -o wide
```

### Cảnh 7 – Tạo topic
🟣 **MASTER**
```bash
clear; kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --create --bootstrap-server localhost:9092 --topic $TOPIC; kubectl exec -it kafka-0 -n kafka -- /opt/kafka/bin/kafka-topics.sh --describe --bootstrap-server localhost:9092 --topic $TOPIC
```

### Cảnh 8 – Producer và Consumer
Chia 2 terminal trên 🟣 master (trái = consumer, phải = producer). Cả hai đều chạy khối này trước:
```bash
clear; grep kafka /etc/hosts; source $HOME/dissys/bin/activate; cd <THƯ_MỤC_CHỨA_FILE_PY>
```
Terminal trái (consumer, chạy trước, để chạy):
```bash
python consumer.py
```
Terminal phải (producer, chạy sau khi consumer đã chạy):
```bash
python producer.py
```
Chờ consumer in đủ 10 dòng `Received message: Hello Kafka ...`, rồi `Ctrl+C` ở terminal trái.

### Cảnh 9 – (Tuỳ chọn) Scale và dọn
Chỉ quay nếu nhóm có làm phần mở rộng.
🟣 **MASTER**
```bash
clear; kubectl get pods -n kafka -o wide
```
Dọn nginx cuối video:
```bash
kubectl delete svc web-app; kubectl delete deployment web-app
```

### Thứ tự tóm tắt
| Cảnh | Nội dung | Máy |
|---|---|---|
| 1 | Thông tin máy | 🟣 🟠 |
| 2 | Swap / SELinux / firewall / kernel | 🟣 🟠 |
| 3 | containerd + công cụ K8s | 🟣 🟠 |
| 4 | Node Ready, pod hệ thống | 🟣 (🟠 kubelet) |
| 5 | Nginx + NodePort + trình duyệt | 🟣 (🟠 curl) |
| 6 | Kafka đã deploy | 🟣 |
| 7 | Tạo topic | 🟣 |
| 8 | Producer / Consumer | 🟣 |
| 9 | (Tuỳ chọn) Scale, dọn | 🟣 |

Mẹo: khối nào dài có thể lỗi vì copy xuống dòng; dán thử trước khi quay. Nếu lệnh in ra quá dài (cảnh 6), có thể thêm `| head -40`.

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

### Phần 8 – Mở rộng (làm thêm thì điểm cộng, tùy yêu cầu thầy)
- Scale lên 3 broker: ảnh `kubectl get pods -n kafka -o wide` có `kafka-2`.
- Thử 2 consumer cùng `group.id` để thấy partition chia ra (Fig. 9): chạy 2 terminal `python consumer.py`, chụp output.

### Phần 9 – Khó khăn & cách giải quyết
Liệt kê lỗi thực tế gặp (VD: VM để NAT nên không ping được; swap/ZRAM; `SystemdCgroup`; thiếu `/etc/hosts`; IP pod đổi) và cách sửa. Rất nên có phần này.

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
