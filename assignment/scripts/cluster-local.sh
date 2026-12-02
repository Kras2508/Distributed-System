#!/usr/bin/env bash
# Chạy 5 node bằng 5 tiến trình trên máy (phương án dự phòng khi không có Docker).
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
mkdir -p data
for i in 1 2 3 4 5; do
  NODE_ID=$i CLUSTER_CONFIG=config/cluster.local.json DATA_DIR=data/node-$i \
    node dist/src/main.js > "data/node-$i.log" 2>&1 &
done
echo "5 node đang chạy; log ở data/node-*.log. Dừng: pkill -f dist/src/main.js"
wait
