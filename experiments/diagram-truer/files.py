# What the boxes of saved diagrams open: a file, a folder, or neither (a person, a service).
# python3 experiments/diagram-truer/files.py <set,...> <tag@model> ... [--maps]
import json,sys,os,re
b='experiments/diagram-truer/'; S=json.load(open(b+'sets.json')); arms=[a for a in sys.argv[2:] if a[0]!='-']
for arm in arms:
    f=d=n=k=mf=md=0
    for s in dict.fromkeys(x for g in sys.argv[1].split(',') for x in S[g]):
        p=f"{b}out/runs/{arm}/{s.replace('/','__')}__1.graph.json"; q=f"{b}out/prompts/{arm.split('@')[0]}/{s.replace('/','__')}.json"
        if not os.path.exists(p): continue
        P=json.load(open(q)); tree=set(P['fileTree'].split('\n')); k+=1
        isdir=lambda x:any(True for _ in ()) or x in dirs
        dirs={t[:i] for t in tree for i,c in enumerate(t) if c=='/'}
        for x in json.load(open(p))['nodes']:
            if not x['path']: n+=1
            elif x['path'] in dirs: d+=1
            else: f+=1
        for e in P['map']['entries']:
            if e in dirs: md+=1
            else: mf+=1
    t=f+d+n
    if not k: continue
    print(arm.ljust(16),sys.argv[1].ljust(14),f"{k:3} repos, {t/k:.1f} boxes: file {f/t:.0%} ({f/k:.1f}) folder {d/t:.0%} ({d/k:.1f}) neither {n/t:.0%} | map entries: file {mf/(mf+md):.0%} of {(mf+md)/k:.0f}")
