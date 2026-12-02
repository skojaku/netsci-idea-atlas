#!/bin/bash
cd "$(dirname "$0")"
rm -f ~/.cache/atlas-chrome-profile-rec/Singleton*
rm -rf $1; mkdir $1
GPU_ALLOW=3 LD_PRELOAD=$PWD/hide.so setsid nohup /home/skojaku/miniforge3/envs/human2ai/bin/python -u rec.py $1 > $1.log 2>&1 < /dev/null &
echo $! > rec.pid
