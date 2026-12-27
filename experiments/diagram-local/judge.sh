#!/bin/bash
# judge.sh <tag> <sample> <label> ... : blind judge over all nine repositories, luna included, about $0.12.
# audit.ts reads only sample 1, so sample N of each label is linked as sample 1 of <label>@N.
tag=$1 s=$2; shift 2; R=experiments/diagram-savant/out/runs; arms=()
for l in luna "$@"; do
  a="$l@$s"; mkdir -p "$R/$a"; arms+=("$a")
  for d in "$R/$l"/*__$s; do b=$(basename "$d"); ln -sfn "$(realpath "$d")" "$R/$a/${b%__*}__1"; done
done
for r in $(python3 -c "import json;print(*json.load(open('experiments/diagram-savant/expected.json')))"); do
  AUDIT_TAG=.$tag vercel env run -p gitdiagram-coderabbit-preview -- bun --conditions=react-server experiments/diagram-savant/audit.ts $r "${arms[@]}" 2>&1 | grep -v -i 'vercel\|retriev' | tail -2 &
done; wait
python3 experiments/diagram-local/tally.py $tag
