#!/usr/bin/env bash
# 重新生成伊斯坦布尔统一地图资源（约 1 分钟）
set -euo pipefail
cd "$(dirname "$0")/.."; RAW="${1:-/root/.cache/ctmap2}"
[ -f "$RAW/building.parquet" ] || bash tools/fetch-istanbul.sh "$RAW"
for d in core umraniye; do ( DIST=$d python3 tools/bake-map-istanbul.py "$RAW" && DIST=$d python3 tools/bake-map-istanbul-game.py "$RAW" ) > "$RAW/$d.log" 2>&1 & done
wait; tail -n 3 "$RAW"/core.log "$RAW"/umraniye.log; cat assets/maps/manifest.js
