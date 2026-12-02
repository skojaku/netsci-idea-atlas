#!/bin/bash
# Launch one embedding process per GPU. Usage: scripts/embed_all_gpus.sh data/250k [n_gpus]
set -e
cd "$(dirname "$0")/.."
DATA=${1:-data/250k}; NG=${2:-4}
mkdir -p logs
for g in $(seq 0 $((NG - 1))); do
  ( GPU=$g; source scripts/env.sh; nohup python -u pipeline/embed.py --data "$DATA" --rank $g --world $NG \
      > logs/embed_$(basename $DATA)_$g.log 2>&1 & )
done
echo "launched $NG ranks; logs/embed_$(basename $DATA)_*.log"
