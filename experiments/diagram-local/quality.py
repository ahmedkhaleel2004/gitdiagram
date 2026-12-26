# Free score over every sample: python3 quality.py <label> <label> ... (runs score.ts first)
import json,subprocess,sys,collections
labels=sys.argv[1:]
subprocess.run(['bun','--conditions=react-server','experiments/diagram-savant/score.ts',*labels],check=True,stdout=subprocess.DEVNULL)
S=collections.defaultdict(list)
for x in json.load(open('experiments/diagram-savant/out/score.json')): S[x['label']].append(x)
print('label'.ljust(40),'runs  core          static        nodes edges  supported/run')
for k in labels:
    R=S[k]
    if not R: print(k,'no graphs'); continue
    s=lambda f: sum(r[f] for r in R)
    n=len(R)
    print(k.ljust(40),str(n).rjust(3),f" {s('covered')}/{s('modules')} {s('covered')/s('modules'):.0%}".ljust(14),f"{s('staticSupported')}/{s('internal')} {s('staticSupported')/max(1,s('internal')):.0%}".ljust(14),f"{s('nodes')/n:5.1f} {s('edges')/n:5.1f} {s('staticSupported')/n:6.1f}")
