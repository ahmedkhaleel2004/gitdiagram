# How many core modules the best N files hold, for ways of ranking a repository's files.
# uv run --with numpy --with scikit-learn python experiments/diagram-map/ranking.py <features.json> <expected.json>
import json,sys,re,collections,numpy as np
R=json.load(open(sys.argv[1]));E=json.load(open(sys.argv[2]))
by=collections.defaultdict(list)
for r in R: by[r['slug']].append(r)
MOD=re.compile(r'(?:^|/)(?:index|mod|__init__)\.[^/]+$');SUP=re.compile(r'(?:^|/)(?:types?|constants?|utils?|helpers?|errors?|[^/]*Error)\.[^/]+$|\.d\.ts$',re.I)
MAN=re.compile(r'(?:package\.json|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|build\.gradle(?:\.kts)?|mix\.exs|composer\.json|Gemfile|CMakeLists\.txt)$')
ENTRY=re.compile(r'(?:^|/)(?:main|app|server|application|program|cli|index|lib)\.[^/]+$',re.I)
def feats(rs):
    n=len(rs); mu=max(r['users'] for r in rs) or 1; ms=max(r['size'] for r in rs) or 1
    # PageRank: a file is worth what uses it
    ix={r['path']:i for i,r in enumerate(rs)}; out=np.array([max(1,r['uses']) for r in rs],float)
    pr=np.ones(n)/n
    for _ in range(20):
        nx=np.full(n,.15/n)
        for i,r in enumerate(rs):
            for u in r['userList']:
                if u in ix: nx[i]+=.85*pr[ix[u]]/out[ix[u]]
        pr=nx
    X=[]
    for i,r in enumerate(rs):
        p=r['path']
        X.append([np.log1p(r['users']),np.log1p(r['users'])/np.log1p(mu),np.log1p(r['usersOutside']),np.log1p(r['userFolders']),
          np.log1p(r['size']/1000),np.log1p(r['size'])/np.log1p(ms),np.log1p(r['uses']),np.log(pr[i]*n),
          -r['depth'],-min(r['nameRank'],200)/200,r['nameRank']<12,r['nameRank']<40,bool(MOD.search(p)) and r['size']<6000,bool(SUP.search(p)),bool(ENTRY.search(p)),bool(re.search(r'(^|/)(scripts?|tools?|bench|ci|build)/',p)),r['users']==0])
    return np.array(X,float)
NAMES='logusers relusers outside folders size relsize uses pagerank depth name name12 name40 module support entry scripts unused'.split()
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
slugs=[s for s in by]; F={s:feats([r for r in by[s] if not MAN.search(r['path'])]) for s in slugs}
P={s:[r['path'] for r in by[s] if not MAN.search(r['path'])] for s in slugs}
Y={s:np.array([ (p in E[s]) for p in P[s]]) for s in slugs}
FY={s:np.array([ any(p.startswith(m+'/') for m in E[s]) for p in P[s]]) for s in slugs}
def recall(s,score,N,pen=0):
    # greedy with a soft penalty for files of a folder already picked
    order=[];cnt=collections.Counter();sc=score.copy();left=set(range(len(sc)))
    idx=np.argsort(-sc,kind='stable')[:N*12]; cand=list(idx)
    while cand and len(order)<N:
        b=max(cand,key=lambda i:sc[i]-pen*np.log1p(cnt[P[s][i].rsplit('/',1)[0]])); order.append(b);cand.remove(b);cnt[P[s][b].rsplit('/',1)[0]]+=1
    top=[P[s][i] for i in order]
    return sum(any(t==m or t.startswith(m+'/') for t in top) for m in E[s])
def report(name,fn,pens=(0,)):
    for pen in pens:
        print(name.ljust(26),f'pen {pen}',*[f'@{N} {sum(recall(s,fn(s),N,pen) for s in slugs)/sum(len(E[s]) for s in slugs):.0%}' for N in (20,30,45,60,90)])
report('name (today)',lambda s:F[s][:,9]*200)
report('pagerank',lambda s:F[s][:,7]); report('users',lambda s:F[s][:,0]); report('size',lambda s:F[s][:,4])
def cv(cols,C=.3):
    out={}
    for s in slugs:
        tr=[t for t in slugs if t!=s]
        X=np.vstack([F[t][:,cols] for t in tr]);y=np.concatenate([Y[t]|FY[t]*0 for t in tr]);w=np.concatenate([np.full(len(Y[t]),1/len(Y[t])) for t in tr]);w*=len(w)/w.sum()
        sc=StandardScaler().fit(X); m=LogisticRegression(C=C,max_iter=500).fit(sc.transform(X),y,sample_weight=w)
        out[s]=sc.transform(F[s][:,cols])@m.coef_[0]
    return out,dict(zip([NAMES[c] for c in cols],(m.coef_[0]/sc.scale_).round(2)))
sets={'all':list(range(17)),'graph+size+name':[0,3,4,6,7,8,9,12,13,14,15,16],'users,size,name,mod':[0,4,9,12,13],'size,users,uses,flags':[0,4,6,12,13,15,16],'no name':[0,2,3,4,6,7,8,12,13,14,15]}
if __name__=='__main__':
  for k,c in sets.items():
    o,co=cv(c); report('cv '+k,lambda s:o[s],(0,.3,.6)); print('   ',co)
