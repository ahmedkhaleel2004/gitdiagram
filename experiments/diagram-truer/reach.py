# How much of a diagram a reader reaches by following arrows from its start:
# python3 experiments/diagram-truer/reach.py <tag@model> <set>
import json,sys,os
b='experiments/diagram-truer/'; S=json.load(open(b+'sets.json'))
for arm in sys.argv[2:]:
    n=r=e=d=k=0
    for slug in (x for s in sys.argv[1].split(',') for x in S[s]):
        f=f"{b}out/runs/{arm}/{slug.replace('/','__')}__1.graph.json"
        if not os.path.exists(f): continue
        g=json.load(open(f)); k+=1
        out={}
        for x in g['edges']: out.setdefault(x['from'],[]).append(x['to'])
        start=[x['id'] for x in g['nodes'] if not x['path'] and x['id'] in out] or [g['edges'][0]['from']]
        seen=set(start); q=list(start)
        while q:
            for t in out.get(q.pop(),[]):
                if t not in seen: seen.add(t); q.append(t)
        n+=len(g['nodes']); r+=len(seen); e+=len(g['edges']); d+=sum(x['style']=='dashed' for x in g['edges'])
    print(arm.ljust(18),sys.argv[1],f'reached from the start {r/n:.0%} of {n/k:.1f} parts, {e/k:.1f} arrows, {d/k:.1f} dashed')
