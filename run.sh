#!/bin/sh
# Start fc-viewer on http://localhost:8642 (pass --host 0.0.0.0 to serve the LAN).
set -e
cd "$(dirname "$0")"
# pinned packages, install scripts disabled (none of them need one)
[ -d node_modules/three ] || npm ci --ignore-scripts --no-audit --no-fund
# first run: seed the store with the example models (copies; examples/ is only read)
if [ ! -d data/store ]; then
  python3 tools/seed.py demo-assembly examples/demo-assembly-r1.FCStd examples/demo-assembly-r2.FCStd
  python3 tools/seed.py demo-assembly-step examples/demo-assembly-r1.step examples/demo-assembly-r2.step
fi
exec python3 server.py "$@"
