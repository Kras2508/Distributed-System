#!/usr/bin/env bash
# Dựng lại cluster trên MASTER (Fedora) khi IP đổi / cluster hỏng. XÓA cluster cũ.
# Máy đã cài sẵn containerd, kubeadm, kubelet, kubectl và cấu hình theo Lab 1 mục 1-2.
#   bash k8s/master-rebuild.sh                  (IP lấy từ lab/.env)
#   bash k8s/master-rebuild.sh <IP_MASTER> <IP_WORKER>
set -euo pipefail
# Đọc IP_FEDORA, IP_WORKER, WORKER_USER từ lab/.env (mẫu: lab/.env.example)
ENV_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.env"
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a
IP_MASTER=${1:-${IP_FEDORA:?thiếu IP: sửa lab/.env hoặc truyền <IP_MASTER> <IP_WORKER>}}
IP_WORKER=${2:-${IP_WORKER:?thiếu IP_WORKER trong lab/.env}}

echo "== 1. Cấu hình hệ thống của Lab 1 (mục 1-2): chỉ tạo lại phần bị thiếu"
command -v kubeadm >/dev/null && command -v containerd >/dev/null || {
  echo "Chưa cài kubeadm/containerd -> làm Lab 1 mục 1.7-1.9 trước"; exit 1; }
# swap / zram (recover.md mục 3 bật lại zram)
sudo swapoff -a
sudo touch /etc/systemd/zram-generator.conf               # file rỗng = tắt zram ở các lần boot sau
sudo systemctl stop systemd-zram-setup@zram0.service 2>/dev/null || true
# SELinux permissive (lưu cả vào file để còn sau reboot)
sudo setenforce 0 2>/dev/null || true
sudo sed -i 's/^SELINUX=enforcing/SELINUX=permissive/' /etc/selinux/config
sudo systemctl disable --now firewalld 2>/dev/null || true
# module kernel + sysctl
[ -f /etc/modules-load.d/k8s.conf ] || printf 'overlay\nbr_netfilter\n' | sudo tee /etc/modules-load.d/k8s.conf >/dev/null
[ -f /etc/sysctl.d/k8s.conf ] || printf 'net.bridge.bridge-nf-call-iptables = 1\nnet.ipv4.ip_forward = 1\nnet.bridge.bridge-nf-call-ip6tables = 1\n' | sudo tee /etc/sysctl.d/k8s.conf >/dev/null
sudo modprobe overlay; sudo modprobe br_netfilter; sudo sysctl -q --system
# containerd dùng systemd cgroup
if ! sudo grep -q 'SystemdCgroup = true' /etc/containerd/config.toml 2>/dev/null; then
  containerd config default | sudo tee /etc/containerd/config.toml >/dev/null
  sudo sed -i 's/SystemdCgroup = false/SystemdCgroup = true/' /etc/containerd/config.toml
fi
# NetworkManager không đụng vào card của Calico (Lab 1 mục 2)
if [ ! -f /etc/NetworkManager/conf.d/calico.conf ]; then
  printf '[keyfile]\nunmanaged-devices=interface-name:cali*;interface-name:tunl*;interface-name:vxlan.calico\n' | sudo tee /etc/NetworkManager/conf.d/calico.conf >/dev/null
  sudo systemctl reload NetworkManager
fi
sudo systemctl enable --now containerd kubelet >/dev/null 2>&1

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
echo "bash k8s/worker-rebuild.sh \"sudo $(sudo kubeadm token create --print-join-command)\""
echo "(worker phải có lab/.env cùng IP: chạy 'bash sync.sh' trên Fedora trước)"
echo "============================================================="
echo "Sau khi worker join: kubectl get nodes (cả 2 Ready) rồi chạy: bash k8s/deploy.sh"
