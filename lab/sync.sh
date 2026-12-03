#!/usr/bin/env bash
# Chép code từ Fedora sang worker (chỉ file thay đổi), KỂ CẢ lab/.env: hai máy dùng chung một .env,
# sửa trên Fedora rồi sync là worker có ngay. Không chép venv và __pycache__. Đích lấy từ lab/.env: WORKER_USER@IP_WORKER.
#   bash sync.sh            (chạy trên Fedora)
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "Chưa có lab/.env: cp .env.example .env rồi sửa IP"; exit 1; }
set -a; . ./.env; set +a
# Ưu tiên IP_WORKER: tên "worker" trong /etc/hosts có thể còn trỏ về IP cũ sau khi đổi mạng
DEST="${WORKER_USER:?}@${IP_WORKER:-${HOST_WORKER:?thiếu IP_WORKER trong lab/.env}}"
SSH_OPTS="-o ConnectTimeout=5"
echo "==> đồng bộ sang $DEST"
ssh $SSH_OPTS "$DEST" 'mkdir -p ~/Project/DS' || {
  echo "!! Không SSH được $DEST. Kiểm tra: IP_WORKER trong lab/.env đúng chưa (trên worker: hostname -I),"
  echo "   hai máy cùng mạng chưa, worker đã bật SSH chưa (sudo systemctl enable --now ssh)."; exit 1; }
rsync -av -e "ssh $SSH_OPTS" --exclude venv --exclude __pycache__ ../ "$DEST:~/Project/DS/"
echo "==> đã đồng bộ sang $DEST"
