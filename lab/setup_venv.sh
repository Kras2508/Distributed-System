#!/usr/bin/env bash
# Tạo venv Python 3.10 dùng chung cho Lab 2, 3, 4 và sinh code gRPC. Chạy trên MỌI máy:
#   bash setup_venv.sh            rồi mỗi terminal mới:  source venv/bin/activate
set -e
cd "$(dirname "$0")"
if [ ! -f .env ]; then cp .env.example .env; echo "!! Đã tạo lab/.env từ mẫu, nhớ sửa IP_FEDORA / IP_WORKER"; fi
PY=$(command -v python3.10 || true)
if [ -z "$PY" ]; then
  echo "Chưa có python3.10. grpcio==1.48.2 (PDF ghim) chỉ chạy tới Python 3.10."
  echo "  Fedora:  sudo dnf install -y python3.10"
  echo "  Ubuntu:  sudo add-apt-repository -y ppa:deadsnakes/ppa && sudo apt install -y python3.10 python3.10-venv"
  exit 1
fi
[ -d venv ] || "$PY" -m venv venv
. venv/bin/activate
pip install -q --upgrade pip
pip install -q -r lab4/requirements.txt
for d in lab2 lab3 lab4; do bash "$d/gen_proto.sh" 2>/dev/null; done
python -c "import grpc, etcd3, confluent_kafka; print('venv OK, grpc', grpc.__version__)"
echo "Nhớ: source $(pwd)/venv/bin/activate"
