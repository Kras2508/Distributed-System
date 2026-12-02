#!/usr/bin/env bash
# Kiểm tra nhanh trước khi demo (chạy trên master).
# Đọc IP_FEDORA, IP_WORKER, WORKER_USER từ lab/.env (mẫu: lab/.env.example)
ENV_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.env"
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a
IP=$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')
echo "IP master hiện tại: $IP     (/etc/hosts: $(awk '$2=="fedora"{print $1}' /etc/hosts))"
[ "$IP" = "$(awk '$2=="fedora"{print $1}' /etc/hosts)" ] || echo "!! IP ĐÃ ĐỔI -> cluster hỏng, chạy k8s/master-rebuild.sh"
[ -n "${IP_FEDORA:-}" ] && [ "$IP" != "$IP_FEDORA" ] && echo "!! lab/.env ghi IP_FEDORA=$IP_FEDORA nhưng IP hiện tại là $IP -> sửa lab/.env rồi bash sync.sh"
[ -n "${IP_WORKER:-}" ] && { ping -c1 -W2 "$IP_WORKER" >/dev/null && echo "worker $IP_WORKER: ping OK" || echo "!! không ping được worker $IP_WORKER"; }
echo "swap: $(swapon --show --noheadings | wc -l) thiết bị (phải 0)"
kubectl get nodes -o wide && kubectl get pods -n kafka -o wide && kubectl get pods -n etcd -o wide
for h in kafka-0 kafka-1 etcd-0; do
  ip=$(awk -v h=$h '$2==h{print $1}' /etc/hosts); pod=$(kubectl get pod -A -o wide 2>/dev/null | awk -v h=$h '$2==h{print $7}')
  [ -n "$pod" ] && [ "$ip" != "$pod" ] && echo "!! /etc/hosts $h=$ip nhưng pod là $pod -> chạy k8s/update-hosts.sh"
done
timeout 3 bash -c "</dev/tcp/$IP/32379" && echo "etcd NodePort $IP:32379 OK" || echo "!! etcd NodePort $IP:32379 không vào được"
