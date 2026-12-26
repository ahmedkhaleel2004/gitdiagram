# What a review already said of the arrows of replayed diagrams, by their words:
# python3 experiments/diagram-truer/again.py <judge name> <tag@model> ...
import json,sys,glob,os,collections
b='experiments/diagram-truer/out/'; name=sys.argv[1]
for arm in sys.argv[2:]:
    c=collections.Counter(); k=0
    for f in glob.glob(b+f'judged/*.{name}.json'):
        slug=os.path.basename(f)[:-len(name)-6]; g=f'{b}runs/{arm}/{slug}__1.graph.json'
        if not os.path.exists(g): continue
        k+=1; said={r['claim']:r['status'] for r in json.load(open(f))}; g=json.load(open(g)); at={n['id']:n for n in g['nodes']}
        t=lambda i:f"{at[i]['label']} ({at[i]['path'] or 'external'})"
        for e in g['edges']: c[said.get(f"{t(e['from'])} -> {t(e['to'])} : {e['label']}",'not reviewed')]+=1
    n=c['yes']+c['unknown']+c['wrong']; print(arm.ljust(16),f"{k} repositories, {(n+c['not reviewed'])/k:.1f} arrows each, {c['not reviewed']/k:.1f} not reviewed; right {c['yes']/n:.1%} wrong {c['wrong']/n:.1%}")
