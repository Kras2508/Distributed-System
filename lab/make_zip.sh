#!/usr/bin/env bash
# Đóng gói file nộp cho từng lab (chạy trong thư mục lab/):
#   bash make_zip.sh lab2 2352554 2352100   -> 2352554_2352100_lab2.zip
#   bash make_zip.sh lab3 2352554 2352100   -> 2352554_2352100_lab3.zip
#   bash make_zip.sh lab4 2352554 2352100   -> 2352554_2352100.zip   (đúng tên PDF Lab 4 yêu cầu)
# Có: code, .proto, code gRPC đã sinh, cấu hình, README. Không có: venv, __pycache__, PDF đề, ghi chú cá nhân.
set -e
LABN=${1:?usage: $0 <lab2|lab3|lab4> <StudentID1> <StudentID2> [...]}; shift
[ $# -ge 1 ] || { echo "thiếu mã số sinh viên"; exit 1; }
cd "$(dirname "$0")"
[ -d "$LABN" ] || { echo "không có thư mục $LABN"; exit 1; }
IDS="$(IFS=_; echo "$*")"
if [ "$LABN" = lab4 ]; then NAME="$IDS.zip"; else NAME="${IDS}_${LABN}.zip"; fi
rm -f "$NAME"
find "$LABN" -name __pycache__ -prune -exec rm -rf {} +
zip -qr "$NAME" "$LABN" -x "$LABN/*.pdf" "$LABN/instruction.md" "$LABN/submission.md" \
    '*/__pycache__/*' '*.pyc' "$LABN/*.zip"
unzip -l "$NAME"
echo "==> $(pwd)/$NAME"
