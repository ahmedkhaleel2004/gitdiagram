# Adds up one review: python3 experiments/diagram-map/tally.py <judge name>
import json,glob,sys,collections
T=collections.defaultdict(collections.Counter);R=set()
for f in glob.glob(f'experiments/diagram-compact/out/judged/*.{sys.argv[1]}.json'):
    R.add(f)
    for r in json.load(open(f)):
        for x in r['refs']: a,_,s=x.rsplit('/',2); T[a][r['status']]+=1; T[a]['solid wrong']+=s=='solid' and r['status']=='wrong'
print(len(R),'repositories')
for a,c in sorted(T.items()):
    n=c['yes']+c['unknown']+c['wrong']; print(a.ljust(36),f"{n/len(R):.1f} arrows each, right {c['yes']/n:.1%} ({c['yes']/len(R):.1f}), wrong {c['wrong']/n:.1%} (solid {c['solid wrong']/n:.1%})")
