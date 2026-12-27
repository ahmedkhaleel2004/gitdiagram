# How many core modules the saved maps name: python3 experiments/diagram-truer/maps.py <set> <tag> ...
import json,sys,os
b='experiments/diagram-truer/'; S=json.load(open(b+'sets.json')); E={**json.load(open('experiments/diagram-compact/expected.json')),**json.load(open(b+'expected.json'))}
inside=lambda p,f:p==f or p.startswith(f+'/')
d=lambda p:p.count('/')+1
import re
for tag in sys.argv[2:]:
    for st in sys.argv[1].split(','):
        n=a=s=0; low=[]
        for slug in S[st]:
            f=f"{b}out/prompts/{tag}/{slug.replace('/','__')}.json"
            if not os.path.exists(f): continue
            m=json.load(open(f))['map']; core=[m['entries'][int(x)-1] for x in re.findall(r'^(\d+)\*',m['text'],re.M)]
            hit=lambda L:sum(any(inside(p,q) or (inside(q,p) and d(p)>=d(q)-2) for p in L) for q in E[slug])
            h=hit(m['entries']); n+=h; s+=hit(core); a+=len(E[slug])
            if h<.75*len(E[slug]): low.append(f"{slug.split('/')[1]} {h}/{len(E[slug])}")
        print(tag.ljust(8),st.ljust(7),f'on map {n/a:.0%} starred {s/a:.0%}',', '.join(low))
