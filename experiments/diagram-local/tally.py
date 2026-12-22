import json,glob,collections,sys
T=collections.defaultdict(collections.Counter)
for f in glob.glob(f'experiments/diagram-savant/out/*.{sys.argv[1]}.audit.json'):
    for a in json.load(open(f))['audit']:
        for r in a['refs']: T[r.rsplit('/',1)[0]][a['status']]+=1
for a,x in T.items(): n=sum(x.values()); print(a.ljust(40),dict(x),n,f"yes {x['yes']/n:.0%} wrong {x['wrong']/n:.0%}")
