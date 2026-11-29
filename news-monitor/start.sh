#!/usr/bin/env bash
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
[ -f web/dist/index.html ] || npm run build
NM_OPEN=1 NODE_USE_ENV_PROXY=1 exec node server/index.js
