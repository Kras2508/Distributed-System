#!/usr/bin/env bash
# Chép code từ Fedora sang worker (chỉ file thay đổi), KỂ CẢ lab/.env: hai máy dùng chung một .env,
# sửa trên Fedora rồi sync là worker có ngay. Không chép venv và __pycache__. Đích lấy từ lab/.env: WORKER_USER@HOST_WORKER (hoặc IP_WORKER nếu không có).
#   bash sync.sh            (chạy trên Fedora)
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "Chưa có lab/.env: cp .env.example .env rồi sửa IP"; exit 1; }
set -a; . ./.env; set +a
DEST="${WORKER_USER:?}@${HOST_WORKER:-${IP_WORKER:?}}"  # ưu tiên tên máy (HOST_WORKER)
ssh "$DEST" 'mkdir -p ~/Project/DS'
rsync -av --exclude venv --exclude __pycache__ ../ "$DEST:~/Project/DS/"
echo "==> đã đồng bộ sang $DEST"
