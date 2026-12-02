#!/usr/bin/env bash
# Dựng lại cluster trên MASTER (Fedora) khi IP đổi / cluster hỏng. XÓA cluster cũ.
# Máy đã cài sẵn containerd, kubeadm, kubelet, kubectl và cấu hình theo Lab 1 mục 1-2.
#   bash k8s/master-rebuild.sh <IP_MASTER> <IP_WORKER>
set -euo pipefail
IP_MASTER=${1:?usage: $0 <IP_MASTER> <IP_WORKER>}
IP_WORKER=${2:?usage: $0 <IP_MASTER> <IP_WORKER>}

echo "== 1. swap, SELinux, firewall (mất sau reboot nên làm lại mỗi lần)"
sudo swapoff -a
sudo touch /etc/systemd/zram-generator.conf               # tắt hẳn zram cho các lần boot sau
sudo systemctl stop systemd-zram-setup@zram0.service 2>/dev/null || true
sudo setenforce 0 || true
sudo systemctl disable --now firewalld 2>/dev/null || true
sudo modprobe overlay; sudo modprobe br_netfilter; sudo sysctl -q --system

echo "== 2. /etc/hosts: fedora=$IP_MASTER worker=$IP_WORKER"
sudo sed -i -E '/[[:space:]](fedora|worker)$/d' /etc/hosts
printf '%s fedora\n%s worker\n' "$IP_MASTER" "$IP_WORKER" | sudo tee -a /etc/hosts >/dev/null

echo "== 3. reset cluster cũ"
sudo kubeadm reset -f >/dev/null 2>&1 || true
sudo rm -rf /etc/cni/net.d "$HOME/.kube"
sudo systemctl restart containerd

echo "== 4. kubeadm init (pod CIDR 10.244.0.0/16, tránh trùng mạng Wi-Fi/hotspot 192.168.x.x)"
sudo kubeadm init --control-plane-endpoint=fedora --pod-network-cidr=10.244.0.0/16
mkdir -p "$HOME/.kube"
sudo cp /etc/kubernetes/admin.conf "$HOME/.kube/config"
sudo chown "$(id -u):$(id -g)" "$HOME/.kube/config"
kubectl taint nodes fedora node-role.kubernetes.io/control-plane:NoSchedule- || true

echo "== 5. Calico (tự nhận pod CIDR từ kubeadm)"
kubectl apply -f https://raw.githubusercontent.com/projectcalico/calico/v3.26.3/manifests/calico.yaml >/dev/null

echo
echo "================ GỬI LỆNH NÀY CHO MÁY WORKER ================"
echo "bash k8s/worker-rebuild.sh $IP_MASTER $IP_WORKER \"sudo $(sudo kubeadm token create --print-join-command)\""
echo "============================================================="
echo "Sau khi worker join: kubectl get nodes (cả 2 Ready) rồi chạy: bash k8s/deploy.sh"
