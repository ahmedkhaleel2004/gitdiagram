# Node paths the site could not match to a file, so the box has no link: python3 lost.py <arm> ...
import json,glob,sys
for t in sys.argv[1:]:
    un=n=0; ex=[]
    for f in glob.glob(f'experiments/diagram-compact/out/runs/{t}@*/*/response.txt'):
        try: a=json.load(open(f)); g=json.load(open(f.replace('response.txt','graph.json')))
        except Exception: continue
        P={x['id']:x['path'] for x in g['nodes']}
        for q in a['groups']:
            for x in q['nodes']:
                y=x.split(' | ')
                if y[2]!='-' and y[0] in P:
                    n+=1
                    if not P[y[0]]: un+=1; ex.append(f.split('/')[-2][:14]+' '+y[2])
    print(t,'paths',n,'lost',un,ex[:14])
