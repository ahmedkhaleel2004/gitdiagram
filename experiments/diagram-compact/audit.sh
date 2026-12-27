#!/bin/bash
# audit.sh <name> <repo,repo> <arm> ... : the final blind review (diagram-savant/audit.ts, Muse Ember on a small
# free balance it stops at $2 of), sample 1 of each arm in the same call.
name=$1 repos=$2; shift 2; here=experiments/diagram-compact/out/runs; there=experiments/diagram-savant/out/runs; arms=()
for a in "$@"; do ln -sfn "$PWD/$here/$a" "$there/$a"; arms+=("$a"); done
for r in ${repos//,/ }; do
  AUDIT_TAG=.$name vercel env run -p gitdiagram-coderabbit-preview -- bun --conditions=react-server experiments/diagram-savant/audit.ts "$r" "${arms[@]}" 2>&1 | grep -v -i 'vercel\|retriev' | tail -2 &
done; wait
python3 - "$name" <<'P'
import json,glob,collections,sys
T=collections.defaultdict(collections.Counter)
for f in glob.glob(f'experiments/diagram-savant/out/*.{sys.argv[1]}.audit.json'):
    for a in json.load(open(f))['audit']:
        for r in a['refs']: T[r.rsplit('/',1)[0]][a['status']]+=1
for a,x in T.items(): n=sum(x.values()); print(a.ljust(44),dict(x),n,f"yes {x['yes']/n:.1%} wrong {x['wrong']/n:.1%}")
P
