# How many core modules a prompt names at all, without asking a model: python3 named.py <tag> ...
import json,sys
exp=json.load(open('experiments/diagram-compact/expected.json')); split=json.load(open('experiments/diagram-compact/split.json'))
def named(u,m):
    # a tree line "src/: a.ts b.ts", an index folder "[src/]" with its lines, or a full path
    if m in u: return True
    d,_,b=m.rpartition('/')
    for l in u.split('\n'):
        if l.startswith((d+'/' if d else '(root)')+': ') and b in l.split(': ',1)[1].split(): return True
    head='['+(d+'/' if d else 'root')+']'
    if head in u:
        for l in u.split(head,1)[1].split('\n')[1:]:
            if l.startswith('['): break
            if l.split(' ')[0].lstrip('*')==b: return True
    return '.' not in b and (m+'/') in u
for t in sys.argv[1:]:
    tot={}; low=[]; chars=0
    for slug,mods in exp.items():
        if not mods: continue
        u=json.load(open(f"experiments/diagram-compact/out/prompts/{t}/{slug.replace('/','__')}.json"))['user']; chars+=len(u)
        k=sum(named(u,m) for m in mods); g=next(s for s in split if slug in split[s])
        a=tot.setdefault(g,[0,0]); a[0]+=k; a[1]+=len(mods)
        if k<.8*len(mods): low.append(f'{slug.split("/")[1][:12]} {k}/{len(mods)}')
    print(t,{g:f'{a}/{b} {a/b:.0%}' for g,(a,b) in tot.items()},'chars',chars//len(exp),low)
