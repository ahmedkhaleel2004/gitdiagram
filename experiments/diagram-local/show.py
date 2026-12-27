import json,sys
for l in open('experiments/diagram-cheaper/out/runs.jsonl'):
  r=json.loads(l)
  if sys.argv[1] not in r['label']: continue
  t=r.get('timings') or {}
  print(r['label'][-24:],r['repo'][:22],'in',r.get('in'),'out',r.get('out'),'first',r['firstMs'],'total',r['totalMs'],'nodes',r.get('nodes'),'edges',r.get('edges'),'gen',round(t.get('predicted_per_second',0)),r.get('issues'),(r.get('failure') or '')[:160],r.get('inr') or '')
