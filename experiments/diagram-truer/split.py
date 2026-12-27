# A comparison of whole diagrams, large and small repositories apart:
# python3 experiments/diagram-truer/split.py <prefer name> [--why]
import json,glob,sys,os,collections
b='experiments/diagram-truer/'; S=json.load(open(b+'sets.json')); L=set(S['large'])|set(S.get('unread-large',[]))
G=collections.defaultdict(list)
for f in glob.glob(f'{b}out/preferred/{sys.argv[1]}/*.json'):
    r=json.load(open(f)); G['large' if r['slug'] in L else 'small'].append(r)
for k,R in sorted(G.items()):
    c=collections.Counter(r['better'] for r in R); m=lambda w,i:sum(r[w][i] for r in R)/len(R)
    print(k,len(R),f"wins {c['after']} losses {c['before']} ties {c['same']} |",', '.join(f"{x} {m('before',i):.1f} -> {m('after',i):.1f}" for i,x in enumerate(('truth','choice','clarity'))))
    if '--why' in sys.argv:
        for r in sorted(R,key=lambda r:r['better']): print('  ',r['better'],r['slug'],r['before'],r['after'],r['why'][:330])
