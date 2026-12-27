# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = ["torch==2.5.1","torchaudio==2.5.1","num2words","soundfile"]
# [[tool.uv.index]]
# url = "https://download.pytorch.org/whl/cpu"
# ///
import json,sys,subprocess,re,numpy as np,torch,torchaudio
from num2words import num2words
D=sys.argv[1]
b=torchaudio.pipelines.WAV2VEC2_ASR_LARGE_960H;m=b.get_model().eval();L={c:i for i,c in enumerate(b.get_labels())}
def spell(w):
    w=re.sub(r"(\d+)\.(\d+)",lambda x:num2words(int(x[1]))+" point "+" ".join(num2words(int(c)) for c in x[2]),w.replace(",",""))
    w=re.sub(r"\d+",lambda x:" "+num2words(int(x[0]))+" ",w)
    return re.sub(r"[^A-Z']","",w.upper())
for s in json.load(open(D+"/samples.json")):
    pcm=subprocess.run(["ffmpeg","-v","error","-i",s["mp3"],"-ar","16000","-ac","1","-f","f32le","-"],capture_output=True).stdout
    x=torch.from_numpy(np.frombuffer(pcm,np.float32).copy())[None]
    text=" ".join(b["narration"] for b in s["beats"]);W=text.split()
    toks=[];own=[]
    for i,w in enumerate(W):
        t=spell(w)
        if not t: continue
        if toks: toks.append(L["|"]);own.append(-1)
        for c in t: toks.append(L[c]);own.append(i)
    with torch.inference_mode(): e=torch.log_softmax(m(x)[0],-1)
    a,sc=torchaudio.functional.forced_align(e,torch.tensor([toks]),blank=0)
    sp=torchaudio.functional.merge_tokens(a[0],sc[0].exp());r=x.shape[1]/e.shape[1]/16000
    out={}
    for t,o in zip(sp,own):
        if o<0: continue
        q=out.setdefault(o,[t.start*r,t.end*r,[]]);q[1]=t.end*r;q[2].append(t.score)
    json.dump([{"i":i,"w":W[i],"s":v[0],"e":v[1],"p":float(np.mean(v[2]))} for i,v in out.items()],open(f"{D}/{s['slug']}.fa.json","w"))
    print(s["slug"],len(W),len(out),round(np.mean([np.mean(v[2]) for v in out.values()]),3),flush=True)
