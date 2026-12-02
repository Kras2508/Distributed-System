#!/usr/bin/env bash
# Ghi IP pod hiện tại của kafka-* và etcd-0 vào /etc/hosts của master.
# Chạy lại mỗi khi pod bị tạo lại (IP pod đổi).
set -euo pipefail
LINES=$(
  kubectl get pods -n kafka -l app=kafka -o jsonpath='{range .items[*]}{.status.podIP} {.metadata.name} {.metadata.name}.kafka-service.kafka.svc.cluster.local{"\n"}{end}'
  kubectl get pods -n etcd -l app=etcd -o jsonpath='{range .items[*]}{.status.podIP} {.metadata.name} {.metadata.name}.etcd-service.etcd.svc.cluster.local{"\n"}{end}'
)
sudo sed -i -E '/[[:space:]](kafka-[0-9]+|etcd-[0-9]+)([[:space:]]|$)/d' /etc/hosts
echo "$LINES" | grep -v '^\s*$' | sudo tee -a /etc/hosts
