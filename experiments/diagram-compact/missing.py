# Core modules an arm misses, and whether its prompt named them: python3 missing.py <arm> [tag]
import json,glob,sys,collections
arm=sys.argv[1]; tag=arm.split('@')[0]; exp=json.load(open('experiments/diagram-compact/expected.json'))
ins=lambda p,f:p==f or p.startswith(f+'/')
for slug,mods in exp.items():
    s=slug.replace('/','__'); miss=collections.Counter(); n=0
    for f in glob.glob(f'experiments/diagram-compact/out/runs/{arm}/{s}__*/graph.json'):
        n+=1; P=[x['path'] for x in json.load(open(f))['nodes'] if x['path']]
        for m in mods:
            if not any(ins(p,m) or (ins(m,p) and p.count('/')>=m.count('/')-2) for p in P): miss[m]+=1
    if not n: continue
    u=json.load(open(f'experiments/diagram-compact/out/prompts/{tag}/{s}.json'))['user']
    print(slug[:14],n,[f"{m.split('/')[-1]}:{c}{'' if m.split('/')[-1] in u else ' UNNAMED'}" for m,c in miss.most_common(12)])
