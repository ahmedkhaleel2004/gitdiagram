# A diagram as text: python3 experiments/diagram-truer/show.py <tag@model> <repo part> ...
import json,sys,glob
arm=sys.argv[1]
for part in sys.argv[2:]:
    for f in sorted(glob.glob(f'experiments/diagram-truer/out/runs/{arm}/*{part}*__1.graph.json')):
        g=json.load(open(f)); at={n['id']:n for n in g['nodes']}; groups={x['id']:x['label'] for x in g['groups']}
        print('=====',f.split('/')[-1].split('__1')[0],arm); by={}
        for n in g['nodes']: by.setdefault(groups.get(n['groupId'],'(outside)'),[]).append(f"{n['label']} [{'/'.join((n['path'] or '-').split('/')[-2:])}]")
        for k,v in by.items(): print(' ',k,':',' · '.join(v))
        for e in g['edges']: print('   ',at[e['from']]['label'],'-->' if e['style']=='solid' else '-.->',at[e['to']]['label'],':',e['label'])
