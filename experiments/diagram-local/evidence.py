# Does an arrow's citation predict the blind judge's verdict? python3 evidence.py <audit tag>
import json,glob,collections,sys
T=collections.defaultdict(collections.Counter)
for f in glob.glob(f'experiments/diagram-savant/out/*.{sys.argv[1]}.audit.json'):
    slug=f.split('/')[-1].split('.'+sys.argv[1])[0]
    src=json.load(open(f'experiments/diagram-savant/out/{slug}.json'))['sources']
    ref=src['references']; read=set(src['readPaths'])
    cov=lambda a,p: p==a or p.startswith(a+'/')
    def linked(a,b): return any(cov(b,t) for f in read if cov(a,f) for t in ref.get(f,[]))
    for a in json.load(open(f))['audit']:
        for r in a['refs']:
            arm,i=r.rsplit('/',1)
            g=json.load(open(f'experiments/diagram-savant/out/runs/{arm}/{slug}__1/graph.json'))
            e=g['edges'][int(i)]; N={n['id']:n['path'] for n in g['nodes']}
            x,y=N.get(e['from']),N.get(e['to'])
            if not x or not y: k='external side'
            elif x==y: k='same file'
            elif linked(x,y): k='forward ref'
            elif linked(y,x): k='only reverse ref'
            else: k='no ref'
            k+=', cited' if e.get('evidencePath') else ', uncited'
            T[arm][(k,a['status'])]+=1; T['ALL'][(k,a['status'])]+=1
for arm,c in T.items():
    print(arm)
    for k in sorted({k for k,_ in c}):
        y,u,w=(c[(k,s)] for s in('yes','unknown','wrong')); print(f'   {k:32} {y+u+w:4}  yes {y/(y+u+w):.0%}  wrong {w/(y+u+w):.0%}')
