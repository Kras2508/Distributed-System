#!/usr/bin/env bash
# Chép code từ Fedora sang worker (chỉ file thay đổi). Không chép venv, __pycache__ và .env
# (mỗi máy giữ .env riêng). Đích lấy từ lab/.env: WORKER_USER@HOST_WORKER (hoặc IP_WORKER nếu không có).
#   bash sync.sh            (chạy trên Fedora)
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "Chưa có lab/.env: cp .env.example .env rồi sửa IP"; exit 1; }
set -a; . ./.env; set +a
DEST="${WORKER_USER:?}@${HOST_WORKER:-${IP_WORKER:?}}"  # ưu tiên tên máy (HOST_WORKER)
ssh "$DEST" 'mkdir -p ~/Project/DS'
rsync -av --exclude venv --exclude __pycache__ --exclude .env ../ "$DEST:~/Project/DS/"
# worker chưa có .env thì tạo từ .env của Fedora (cùng IP)
ssh "$DEST" "[ -f ~/Project/DS/lab/.env ] || cat > ~/Project/DS/lab/.env" < .env
echo "==> đã đồng bộ sang $DEST"
