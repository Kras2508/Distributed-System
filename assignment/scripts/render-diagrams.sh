#!/usr/bin/env bash
# Render the English report diagrams (report/diagrams.md) to report/figures/diagrams-N.png,
# then build report/main.pdf. Block N in diagrams.md becomes diagrams-N.png.
# First run needs network: npx downloads @mermaid-js/mermaid-cli and a headless Chromium.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p report/figures
npx -y @mermaid-js/mermaid-cli@11 -i report/diagrams.md -o report/figures/diagrams.md -e png -s 2 -b white
rm -f report/figures/diagrams.md
if command -v latexmk >/dev/null; then
  (cd report && latexmk -pdf -interaction=nonstopmode main.tex)
fi
echo "Done: report/figures/diagrams-*.png, report/main.pdf"
