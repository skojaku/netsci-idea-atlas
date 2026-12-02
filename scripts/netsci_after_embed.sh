#!/bin/bash
# Wait for the netsci embedding ranks, then build the layout and serve on port 8765 (GPU 0).
cd "$(dirname "$0")/.."
while pgrep -f "[p]ipeline/embed.py --data data/netsci_clean" >/dev/null; do sleep 30; done
source scripts/env.sh
python -u pipeline/layout.py --data data/netsci_clean > logs/layout_netsci_clean.log 2>&1 || { echo LAYOUT_FAILED; exit 1; }
ATLAS_FIELD="network science" scripts/serve.sh data/netsci_clean 8765 0
