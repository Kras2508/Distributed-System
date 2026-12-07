#!/usr/bin/env bash
# Render the English report diagrams report/diagrams/diagrams-*.puml (PlantUML, same style as docs/)
# to report/figures/diagrams-*.png, then build report/main.pdf if latexmk is installed.
# Uses a local `plantuml` if present, otherwise the docker.io/plantuml/plantuml image via podman or docker.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p report/figures
if command -v plantuml >/dev/null; then
  (cd report/diagrams && plantuml -charset UTF-8 -tpng -o "$PWD/../figures" diagrams-*.puml)
else
  if command -v podman >/dev/null; then run=(podman run --rm --userns=keep-id); else run=(docker run --rm -u "$(id -u):$(id -g)"); fi
  "${run[@]}" -v "$PWD":/data:Z -w /data/report/diagrams docker.io/plantuml/plantuml:latest \
    -charset UTF-8 -tpng -o /data/report/figures diagrams-*.puml
fi
if command -v latexmk >/dev/null; then
  (cd report && latexmk -pdf -interaction=nonstopmode main.tex)
fi
echo "Done: report/figures/diagrams-*.png, report/main.pdf"
