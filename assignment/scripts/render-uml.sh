#!/usr/bin/env bash
# Render các diagram UML của docs: docs/diagrams/*.puml → docs/diagrams/png/*.png.
# Dùng `plantuml` nếu máy có (cần Graphviz), nếu không thì chạy image docker.io/plantuml/plantuml
# bằng docker hoặc podman. Chạy lại sau mỗi lần sửa file .puml rồi commit cả ảnh.
set -euo pipefail
cd "$(dirname "$0")/../docs/diagrams"
mkdir -p png
files=("${@:-}")
if [ -z "${files[0]}" ]; then files=(*.puml); fi
if command -v plantuml >/dev/null; then
  plantuml -charset UTF-8 -tpng -o "$PWD/png" "${files[@]}"
else
  if command -v podman >/dev/null; then run=(podman run --rm --userns=keep-id); else run=(docker run --rm -u "$(id -u):$(id -g)"); fi
  "${run[@]}" -v "$PWD":/data:Z -w /data docker.io/plantuml/plantuml:latest -charset UTF-8 -tpng -o /data/png "${files[@]}"
fi
echo "Đã render ${#files[@]} diagram vào docs/diagrams/png/"
