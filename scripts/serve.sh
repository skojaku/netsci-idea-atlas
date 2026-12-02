#!/bin/bash
# (Re)start the atlas server on one GPU.  Usage: scripts/serve.sh [data_dir] [port] [gpu]
# Open from a laptop with:  ssh -L 8765:localhost:8765 aster   then http://localhost:8765
cd "$(dirname "$0")/.."
DATA=${1:-data/250k}; PORT=${2:-8765}; GPU=${3:-0}
pid=$(lsof -t -iTCP:$PORT -sTCP:LISTEN 2>/dev/null); [ -n "$pid" ] && kill $pid && sleep 2
mkdir -p logs
source scripts/env.sh
ATLAS_DATA=$DATA nohup python -m uvicorn server.app:app --host 127.0.0.1 --port $PORT \
  > logs/server_$(basename $DATA).log 2>&1 &
for i in $(seq 1 100); do curl -sf -o /dev/null localhost:$PORT/api/meta && { echo "up: http://localhost:$PORT ($DATA)"; exit 0; }; sleep 3; done
echo "server did not come up; see logs/server_$(basename $DATA).log"; exit 1
