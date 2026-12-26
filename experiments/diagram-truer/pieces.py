# Adds up what pieces.ts printed: python3 experiments/diagram-truer/pieces.py <folder>
import json,glob,sys,os,collections
R=collections.defaultdict(dict)
for f in sorted(glob.glob(sys.argv[1]+'/*.*')):
    k,v=os.path.basename(f).split('.'); R[k][v]={r['slug']:r for r in map(json.loads,open(f))}
for k,V in R.items():
    live=V['live']
    for v,rows in V.items():
        s=lambda x:sum(r[x] for r in rows.values()); n=s('core')
        w=sum(r['mapped']>live[g]['mapped'] for g,r in rows.items()); l=sum(r['mapped']<live[g]['mapped'] for g,r in rows.items())
        W=sum(r['starred']>live[g]['starred'] for g,r in rows.items()); X=sum(r['starred']<live[g]['starred'] for g,r in rows.items())
        print(k,v.ljust(5),len(rows),'repos | core modules read',f"{s('read')/n:.0%}",'on map',f"{s('mapped')/n:.0%} (+{w} -{l})",'starred',f"{s('starred')/n:.0%} (+{W} -{X})",'| links',s('links')//len(rows),'lines with links',f"{s('linked')/s('lines'):.0%}",'| characters',s('characters')//len(rows),'| ms',s('ms')//len(rows))
