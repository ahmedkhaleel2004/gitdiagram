// CPU of the map and the most memory a run takes, for one repository in its own process.
// CODE=<checkout> bun --conditions=react-server experiments/diagram-truer/cost.ts <repo>
import { heapStats } from "bun:jsc";
import { prepare, slugsOf } from "./load";
const [slug = ""] = await slugsOf(process.argv[2] ?? "");
const times: number[] = [];
let evidence: unknown;
for (let i = 0; i < 4; i++) {
  const prepared = await prepare(slug);
  times.push(prepared.mapMs);
  evidence = prepared.evidence;
}
Bun.gc(true);
console.log(
  slug.padEnd(26),
  `map ${Math.min(...times).toFixed(0)} ms, peak memory ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB, held after ${(heapStats().heapSize / 1e6).toFixed(0)} MB`,
  evidence ? "" : "nothing",
);
