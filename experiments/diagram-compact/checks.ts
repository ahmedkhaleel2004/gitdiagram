// What the files GitDiagram read say about each judged arrow, against the
// reviewer's verdict: which cheap check would remove wrong arrows and at what cost.
// bun --conditions=react-server experiments/diagram-compact/checks.ts <judge name> [prompts tag]
import { join } from "node:path";
import { Glob } from "bun";
const [name, tag = "a1"] = process.argv.slice(2);
const out = join(import.meta.dir, "out");
const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}/`);
const table = new Map<string, Record<string, number>>();
const byRepo = new Map<string, Record<string, number>>();
for await (const file of new Glob(`*.${name}.json`).scan(join(out, "judged"))) {
  const slug = file.split(".")[0]!;
  const { evidence } = await Bun.file(
    join(out, "prompts", tag, `${slug}.json`),
  ).json();
  const read = new Set<string>(evidence.readPaths);
  const refs: Record<string, string[]> = evidence.references;
  const seen = (node: string) => [...read].some((path) => inside(path, node));
  const names = (a: string, b: string) =>
    Object.entries(refs).some(
      ([path, list]) =>
        inside(path, a) &&
        list.some((target) => inside(target, b) || inside(b, target)),
    );
  for (const row of await Bun.file(join(out, "judged", file)).json()) {
    const [, a, b] = /\(([^()]*)\) -> .*\(([^()]*)\) : /.exec(row.claim) ?? [];
    if (!a || !b) continue;
    let kind: string;
    if (a === "external" || b === "external") kind = "one end outside";
    else if (a === b) kind = "same file";
    else if (names(a, b)) kind = "caller names it";
    else if (names(b, a)) kind = "only the target names the caller";
    else if (read.has(a) && read.has(b))
      kind = refs[a]!.length
        ? "both read, no reference"
        : "both read, caller names nothing";
    else if (read.has(a))
      kind = refs[a]!.length
        ? "caller read, no reference"
        : "caller read, names nothing";
    else if (seen(a) && seen(b)) kind = "folders read in part, no reference";
    else kind = "caller not read";
    if (row.refs.some((r: string) => r.includes("/dashed")))
      kind += " (dashed)";
    const t = table.get(kind) ?? { yes: 0, unknown: 0, wrong: 0 };
    table.set(kind, t);
    t[row.status]!++;
    if (/no reference$/.test(kind)) {
      const r = byRepo.get(slug) ?? { yes: 0, unknown: 0, wrong: 0 };
      byRepo.set(slug, r);
      r[row.status]!++;
    }
  }
}
for (const [kind, t] of [...table].sort()) {
  const n = t.yes! + t.unknown! + t.wrong!;
  console.log(
    kind.padEnd(48),
    String(n).padStart(4),
    JSON.stringify(t),
    "yes",
    `${((100 * t.yes!) / n).toFixed(0)}%`,
    "wrong",
    `${((100 * t.wrong!) / n).toFixed(0)}%`,
  );
}
console.log(
  "no reference, by repository:",
  JSON.stringify(Object.fromEntries(byRepo)),
);
