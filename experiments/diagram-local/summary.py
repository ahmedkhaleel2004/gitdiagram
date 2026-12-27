# latest run of each repo and sample for the labels given: python3 summary.py <label> ...
import json,collections,statistics as s,sys
R=collections.defaultdict(dict)
for l in open('experiments/diagram-cheaper/out/runs.jsonl'):
    r=json.loads(l)
    if r['label'] in sys.argv[1:]: R[r['label']][(r['repo'],r['sample'])]=r
for k,v in R.items():
    v=list(v.values()); ok=[r for r in v if not r.get('failure')]; t=sorted(r['totalMs']/1000 for r in ok); c=[r.get('inr') or r.get('usd') or 0 for r in v]
    print(k.ljust(38),f"ok {len(ok)}/{len(v)}",f"median {s.median(t):.1f} p90 {t[int(len(t)*.9)-1]:.1f} max {t[-1]:.1f}" if t else '',"first",round(s.median(r['firstMs']/1000 for r in ok),1) if ok else '-',"nodes",s.median(r['nodes'] for r in ok) if ok else '-',"edges",s.median(r['edges'] for r in ok) if ok else '-',"cost",round(sum(c)/len(c),4),[(r['repo'][:16],(r.get('failure') or '')[:60]) for r in v if r.get('failure')])
