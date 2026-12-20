#!/bin/bash
# 사용: FAST=1 ./par.sh 이름1 이름2 ...  (var/이름.js 를 2개씩 동시에 시험)
cd "$(dirname "$0")"
run() { SLOT=$2 NODE_PATH=/opt/npm-tools/node_modules timeout 900 node run.js var/$1.js balanced $1 >/dev/null 2>&1; echo "$1: $(python3 score.py $1 | tail -1)"; }
i=0
for v in "$@"; do run $v $((i%2)) & i=$((i+1)); if (( i % 2 == 0 )); then wait; fi; done; wait
