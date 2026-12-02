#!/usr/bin/env bash
# Chạy trên WORKER (Ubuntu VM): reset rồi join lại cluster.
#   bash k8s/worker-rebuild.sh "sudo kubeadm join ..."                       (IP lấy từ lab/.env)
#   bash k8s/worker-rebuild.sh <IP_MASTER> <IP_WORKER> "sudo kubeadm join ..."
set -euo pipefail
# Đọc IP_FEDORA, IP_WORKER, WORKER_USER từ lab/.env (mẫu: lab/.env.example)
ENV_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.env"
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a
if [ $# -ge 3 ]; then IP_MASTER=$1; IP_WORKER=$2; JOIN=$3
else
  JOIN=${1:?thiếu lệnh join (in ra ở cuối master-rebuild.sh)}
  IP_MASTER=${IP_FEDORA:?thiếu IP_FEDORA trong lab/.env}
  IP_WORKER=${IP_WORKER:?thiếu IP_WORKER trong lab/.env}
fi

command -v kubeadm >/dev/null && command -v containerd >/dev/null || {
  echo "Chưa cài kubeadm/containerd -> làm Lab 1 mục 1.7-1.9 trước"; exit 1; }
# Cấu hình Lab 1 mục 1: chỉ tạo lại phần bị thiếu
sudo swapoff -a
sudo sed -i -E 's@^([^#].*[[:space:]]swap[[:space:]].*)$@#\1@' /etc/fstab     # tắt swap vĩnh viễn
sudo ufw disable >/dev/null 2>&1 || true
[ -f /etc/modules-load.d/k8s.conf ] || printf 'overlay\nbr_netfilter\n' | sudo tee /etc/modules-load.d/k8s.conf >/dev/null
[ -f /etc/sysctl.d/k8s.conf ] || printf 'net.bridge.bridge-nf-call-iptables = 1\nnet.ipv4.ip_forward = 1\nnet.bridge.bridge-nf-call-ip6tables = 1\n' | sudo tee /etc/sysctl.d/k8s.conf >/dev/null
sudo modprobe overlay; sudo modprobe br_netfilter; sudo sysctl -q --system
if ! sudo grep -q 'SystemdCgroup = true' /etc/containerd/config.toml 2>/dev/null; then
  containerd config default | sudo tee /etc/containerd/config.toml >/dev/null
  sudo sed -i 's/SystemdCgroup = false/SystemdCgroup = true/' /etc/containerd/config.toml
fi
sudo systemctl enable --now containerd kubelet >/dev/null 2>&1
sudo sed -i -E '/[[:space:]](fedora|worker)$/d' /etc/hosts
printf '%s fedora\n%s worker\n' "$IP_MASTER" "$IP_WORKER" | sudo tee -a /etc/hosts >/dev/null
ping -c 1 -W 2 fedora >/dev/null || { echo "Không ping được fedora ($IP_MASTER)"; exit 1; }

sudo kubeadm reset -f >/dev/null 2>&1 || true
sudo rm -rf /etc/cni/net.d
sudo systemctl restart containerd
eval "$JOIN"
echo "OK. Trên master kiểm tra: kubectl get nodes"
