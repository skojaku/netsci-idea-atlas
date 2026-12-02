#!/bin/bash
# Measurement runs after `extract`, `fitpca`, `refgen` (see measure.py): bf16 variants on 3 GPUs,
# then the int8 / int4 base runs. Usage: bash run_score.sh   (from the repo root)
set -u
M=exps/2026-11-25-browser-compress/measure.py
run() { (GPU=$1 source scripts/env.sh >/dev/null 2>&1; python $M score --base $2 --part $3 > logs/bc_score_$2_${3/\//of}.log 2>&1); }
run 1 bf16 0/3 & run 2 bf16 1/3 & run 3 bf16 2/3 & wait
run 1 int8 0/2 & run 2 int8 1/2 & run 3 int4 0/2 & wait
run 3 int4 1/2
python $M report
