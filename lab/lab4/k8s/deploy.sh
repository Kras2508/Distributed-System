#!/usr/bin/env bash
# Deploy hạ tầng cho Lab 3 + Lab 4 lên cluster: local-path, Kafka (Lab 1), etcd (Lab 3),
# NodePort cho etcd, nginx (Lab 1), tạo topic, cập nhật /etc/hosts. Chạy trên MASTER, chạy lại nhiều lần cũng được.
#   bash k8s/deploy.sh
set -euo pipefail
cd "$(dirname "$0")"
KT="kubectl exec -n kafka kafka-0 -- /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092"

echo "== local-path StorageClass"
kubectl apply -f https://raw.githubusercontent.com/rancher/local-path-provisioner/master/deploy/local-path-storage.yaml >/dev/null

echo "== Kafka + etcd"
kubectl apply -f kafka.yaml -f etcd.yaml >/dev/null
kubectl apply -f etcd-nodeport.yaml >/dev/null

echo "== chờ pod Ready (có thể 2-5 phút lần đầu vì phải tải image)"
kubectl rollout status statefulset/etcd -n etcd --timeout=600s
kubectl rollout status statefulset/kafka -n kafka --timeout=600s

echo "== chờ Kafka nhận lệnh"
for i in $(seq 1 30); do $KT --list >/dev/null 2>&1 && break; sleep 5; done
REPL=$(kubectl get statefulset kafka -n kafka -o jsonpath='{.spec.replicas}')
for t in monitor-data monitor-cmd monitor-result lab-1; do   # lab-1: producer/consumer của Lab 1
  $KT --create --if-not-exists --topic "$t" --partitions 2 --replication-factor "$REPL" 2>&1 | grep -v WARNING || true
done
$KT --list

echo "== nginx của Lab 1 (để demo): http://<IP_MASTER>:30080"
kubectl create deployment web-app --image nginx --replicas 2 --dry-run=client -o yaml | kubectl apply -f - >/dev/null
kubectl create service nodeport web-app --tcp=80:80 --node-port=30080 --dry-run=client -o yaml | kubectl apply -f - >/dev/null

echo "== /etc/hosts"
bash update-hosts.sh

echo "== etcd"
kubectl exec -n etcd etcd-0 -- etcdctl member list -wtable
IP=$(ip route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')
echo
echo "XONG. Agent ở mọi máy dùng:  --server $IP:50051  --etcd $IP:32379"
