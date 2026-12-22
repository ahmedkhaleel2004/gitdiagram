"""What a voice really said, as phonemes: a speech model that writes sounds, so
it cannot be fooled by the spelling the way a transcription is.

  uv run --with torch --with transformers --with soundfile \
    experiments/video-ending/phonemes.py clip.wav ...   (16 kHz mono, a few seconds)
"""
import sys,torch,soundfile as sf
from transformers import AutoModelForCTC, Wav2Vec2FeatureExtractor
from huggingface_hub import hf_hub_download
import json
m="facebook/wav2vec2-lv-60-espeak-cv-ft"
fe=Wav2Vec2FeatureExtractor.from_pretrained(m); mo=AutoModelForCTC.from_pretrained(m)
vocab={i:t for t,i in json.load(open(hf_hub_download(m,"vocab.json"))).items()}
for f in sys.argv[1:]:
    a,sr=sf.read(f); i=fe(a,sampling_rate=sr,return_tensors="pt")
    ids=mo(**i).logits.argmax(-1)[0].tolist(); out=[];p=None
    for x in ids:
        if x!=p and vocab[x] not in("<pad>","<s>","</s>","<unk>"): out.append(vocab[x])
        p=x
    print(f," ".join(out))
