import json,collections
S=collections.defaultdict(lambda:[0]*7)
for x in json.load(open('experiments/diagram-savant/out/score.json')):
    if x['run'].endswith('__1'):
        a=S[x['label']]
        for i,k in enumerate(('covered','modules','staticSupported','internal','nodes','edges')): a[i]+=x[k]
        a[6]+=1
for k,a in S.items(): print(k.ljust(40),'core',a[0],'/',a[1],'static',f'{a[2]/max(1,a[3]):.0%}','nodes',a[4],'edges',a[5],'repos',a[6])
