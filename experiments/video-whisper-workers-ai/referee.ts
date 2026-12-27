// Measures heard words, as heard and set to the audio's pauses by the shipped
// code (voice-alignment.ts), against referee.py's forced alignment.
//   uv run referee.py out && bun referee.ts
import {
  alignTake,
  findPauses,
  snapToPauses,
} from "../../src/server/explainer/voice-alignment";
import { existsSync } from "fs";
const D = import.meta.dir + "/out/";
const J = async (f: string) => JSON.parse(await Bun.file(D + f).text());
const S = await J("samples.json");
const LEAD = 0.4;
export type P = { start: number; end: number };
const st = (v: number[]) => {
  const a = v.map(Math.abs).sort((x, y) => x - y),
    s = [...v].sort((x, y) => x - y);
  const q = (p: number) =>
    Math.round(a[Math.floor(p * (a.length - 1))]! * 1000);
  return `med ${q(0.5)} p90 ${q(0.9)} p95 ${q(0.95)} p99 ${q(0.99)} max ${q(1)} bias ${Math.round(s[s.length >> 1]! * 1000)} >250ms ${((100 * v.filter((x) => Math.abs(x) > 0.25).length) / v.length).toFixed(1)}%`;
};
const R: Record<string, any> = {};
const half = process.env.HALF;
for (const s of S.filter(
  (_: any, i: number) => half === undefined || i % 2 === Number(half),
)) {
  const text = s.beats.map((b: any) => b.narration).join(" ");
  const pcm = new Int16Array(
    new Uint8Array(
      await new Response(
        Bun.spawn([
          "ffmpeg",
          "-v",
          "error",
          "-i",
          s.mp3,
          "-ar",
          "24000",
          "-ac",
          "1",
          "-f",
          "s16le",
          "-",
        ]).stdout,
      ).arrayBuffer(),
    ).buffer,
  );
  const ps = findPauses(Buffer.from(pcm.buffer), 24000);
  const fa: any[] = await J(s.slug + ".fa.json");
  const stored = s.stored.beats.flatMap((b: any) => b.words);
  const toks = [...text.matchAll(/\S+/g)];
  const v: Record<string, any[]> = {};
  if (stored.length === toks.length)
    v["whisper-1"] = stored.map((w: any, i: number) => ({
      from: toks[i]!.index,
      to: toks[i]!.index! + toks[i]![0].length,
      start: w.s - LEAD,
      end: w.e - LEAD,
    }));
  else console.log("len", s.slug, stored.length, toks.length);
  for (const n of ["turbo", "whisper", "turbo-en"]) {
    if (!existsSync(`${D}heard/${s.slug}.${n}.a.json`)) continue;
    const h = await J(`heard/${s.slug}.${n}.a.json`);
    const a = alignTake(text, h.words, s.seconds);
    v[n] = a.words;
    (R[n] ??= { m: [] }).m ??= [];
    R[n].m.push(a.matched / a.total);
  }
  for (const k of Object.keys(v))
    v[k + "+snap"] = snapToPauses(
      text,
      v[k]!,
      ps,
      k.startsWith("turbo") ? 0.08 : 0,
    );
  const beatStart = new Set<number>();
  let c = 0;
  for (const b of s.beats) {
    beatStart.add(c);
    c += b.narration.trim().split(/\s+/).length;
  }
  for (const [k, w] of Object.entries(v)) {
    const r = (R[k] ??= {});
    for (const x of ["all", "end", "beat", "mid"]) r[x] ??= [];
    for (const f of fa) {
      if (f.p < 0.6) continue;
      const d = w[f.i].start - f.s;
      r.all.push(d);
      r.end.push(w[f.i].end - f.e);
      if (beatStart.has(f.i)) r.beat.push(d);
      else if (!ps.some((p) => Math.abs(p.end - f.s) < 0.15)) r.mid.push(d);
    }
  }
  R.fa ??= { pe: [], ps: [], n: 0 };
  for (const p of ps) {
    const i = fa.findIndex((f) => f.s > p.start + 0.05);
    if (i > 0) {
      R.fa.pe.push(fa[i].s - p.end);
      R.fa.ps.push(fa[i - 1].e - p.start);
      R.fa.n++;
    }
  }
}
console.log(
  "referee vs pauses n",
  R.fa.n,
  "\n start",
  st(R.fa.pe),
  "\n end",
  st(R.fa.ps),
);
for (const [k, r] of Object.entries(R)) {
  if (k === "fa") continue;
  console.log(
    "\n" + k,
    r.m
      ? `matched mean ${((100 * r.m.reduce((a: number, b: number) => a + b, 0)) / r.m.length).toFixed(1)} worst ${(100 * Math.min(...r.m)).toFixed(1)}`
      : "",
  );
  for (const x of ["all", "beat", "mid", "end"])
    console.log("  ", x.padEnd(5), r[x].length, st(r[x]));
}
