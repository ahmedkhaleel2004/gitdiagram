#!/bin/bash
# Reads saved answers again with the current code: replay.sh <tag> <new tag> <set,...>
cd "$(dirname "$0")/out" || exit 1
ln -sfn "$1" "prompts/$2"
for model in luna deepseek; do
  [ -d "runs/$1@$model" ] || continue
  mkdir -p "runs/$2@$model"
  find "runs/$1@$model" -name '*__?.json' -exec cp {} "runs/$2@$model/" \;
  (cd ../../.. && env -u CODE bun --conditions=react-server experiments/diagram-truer/score.ts "$2@$model" "$3") &
done
wait
