#!/bin/bash
# arms.sh <samples> <tune|held|all> <model> <tag> ... : one arm after another, 4 requests at a time in all
n=$1 w=$2 m=$3; shift 3
for t in "$@"; do bun --conditions=react-server experiments/diagram-compact/run.ts $t $n $w $m; done
