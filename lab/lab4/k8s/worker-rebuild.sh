#!/usr/bin/env bash
# Chạy trên WORKER (Ubuntu VM): reset rồi join lại cluster.
#   bash k8s/worker-rebuild.sh <IP_MASTER> <IP_WORKER> "sudo kubeadm join fedora:6443 --token ... --discovery-token-ca-cert-hash sha256:..."
set -euo pipefail
IP_MASTER=${1:?usage}; IP_WORKER=${2:?usage}; JOIN=${3:?thiếu lệnh join (in ra ở cuối master-rebuild.sh)}

sudo swapoff -a
sudo ufw disable >/dev/null 2>&1 || true
sudo modprobe overlay; sudo modprobe br_netfilter; sudo sysctl -q --system
sudo sed -i -E '/[[:space:]](fedora|worker)$/d' /etc/hosts
printf '%s fedora\n%s worker\n' "$IP_MASTER" "$IP_WORKER" | sudo tee -a /etc/hosts >/dev/null
ping -c 1 -W 2 fedora >/dev/null || { echo "Không ping được fedora ($IP_MASTER)"; exit 1; }

sudo kubeadm reset -f >/dev/null 2>&1 || true
sudo rm -rf /etc/cni/net.d
sudo systemctl restart containerd
eval "$JOIN"
echo "OK. Trên master kiểm tra: kubectl get nodes"
