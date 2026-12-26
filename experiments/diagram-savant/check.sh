set -eu
base=experiments/diagram-savant
for label in "$@"; do
  for dir in "$base"/out/runs/"$label"/*__1; do
    if test -f "$dir/graph.json" && ! test -f "$dir/judge.json"; then
      name=$(basename "$dir")
      printf '%s %s\n' "$label" "${name%__1}"
    fi
  done
done | xargs -r -P 1 -n 2 env SAMPLES=1 bun --conditions=react-server "$base"/judge.ts
