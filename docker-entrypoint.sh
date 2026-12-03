#!/bin/sh
# Container start: on an empty store, seed the two example models (as run.sh
# does), then serve. Extra arguments go to server.py.
set -e
data=${FC_VIEWER_DATA:-/data}
if [ ! -d "$data/store" ] && [ "${FC_VIEWER_SEED_EXAMPLES:-1}" != 0 ]; then
  python3 tools/seed.py --data "$data" demo-assembly examples/demo-assembly-r1.FCStd examples/demo-assembly-r2.FCStd
  python3 tools/seed.py --data "$data" demo-assembly-step examples/demo-assembly-r1.step examples/demo-assembly-r2.step
fi
exec python3 server.py "$@"
