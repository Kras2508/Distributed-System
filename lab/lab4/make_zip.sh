#!/usr/bin/env bash
# Đóng gói file nộp Lab 4: <StudentID1>_<StudentID2>.zip (ở thư mục lab/)
#   bash lab4/make_zip.sh 2211234 2215678
set -e
[ $# -ge 1 ] || { echo "usage: $0 <StudentID1> <StudentID2> [...]"; exit 1; }
NAME="$(IFS=_; echo "$*").zip"
cd "$(dirname "$0")/.."
rm -f "$NAME"
find lab4 -name __pycache__ -prune -exec rm -rf {} +
zip -qr "$NAME" lab4 -x 'lab4/*.pdf' 'lab4/instruction.md' 'lab4/submission.md' '*/__pycache__/*' '*.pyc' 'lab4/*.zip'
unzip -l "$NAME" | tail -n +1
echo "==> $(pwd)/$NAME"
