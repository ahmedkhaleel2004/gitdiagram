# What the code says about each judged arrow, against the judge's verdict.
# python3 experiments/diagram-map/kinds.py <judge name> <arm> [--show kind]
import json,sys,glob,collections
b='experiments/diagram-compact/out/'; name,arm=sys.argv[1:3]; show=sys.argv[4] if len(sys.argv)>4 else None
T=collections.defaultdict(collections.Counter)
ins=lambda p,f:p==f or p.startswith(f+'/')
for f in glob.glob(b+f'judged/*.{name}.json'):
    slug=f.split('/')[-1].split('.'+name)[0]
    base=arm[5:] if arm.startswith('flip-') else arm
    ev=json.load(open(b+f'prompts/p2/{slug}.json'))['links']
    ev={p:[l['target'] for l in ls] for p,ls in ev}
    def names(a,c): return any(ins(p,a) and any(ins(t,c) or ins(c,t) for t in l) for p,l in ev.items())
    try: g=json.load(open(b+f'runs/{arm}/{slug}__1/graph.json'))
    except: continue
    at={n['id']:n for n in g['nodes']}
    for r in json.load(open(f)):
        for ref in r['refs']:
            a,i,_=ref.rsplit('/',2)
            if a!=arm: continue
            e=g['edges'][int(i)]; x,y=at[e['from']]['path'],at[e['to']]['path']
            k='external' if not x or not y else 'same place' if x==y or ins(x,y) or ins(y,x) else 'forward' if names(x,y) else 'backward' if names(y,x) else 'no link'
            if e['style']=='dashed': k+=' (dashed)'
            T[k][r['status']]+=1
            if k==show: print(slug[:14],r['status'],r['claim'],'|',r['evidence'][:80])
for k,c in sorted(T.items()): n=sum(c.values()); print(k.ljust(22),str(n).rjust(4),f"yes {c['yes']/n:.0%} wrong {c['wrong']/n:.0%}")
