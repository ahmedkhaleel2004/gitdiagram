// Judged arrows against the link the current code finds for them, so the link
// rules can be tuned without a model.
// bun --conditions=react-server experiments/diagram-map/strength.ts <judge name,...> [--wrong]
import { Glob } from "bun";
import { join } from "node:path";
import { createReferenceResolver } from "~/server/generate/source-references";
import { linkFiles } from "~/server/generate/source-symbols";
import { loadRepository } from "../diagram-savant/repos";
const names = process.argv[2]!.split(",");
const out = join(import.meta.dir, "../diagram-compact/out/judged");
const inside = (p: string, f: string) => p === f || p.startsWith(`${f}/`);
const claims = new Map<string, Map<string, string>>();
for (const name of names)
  for await (const file of new Glob(`*.${name}.json`).scan(out)) {
    const slug = file.slice(0, -name.length - 6).replace("__", "/");
    const list = claims.get(slug) ?? claims.set(slug, new Map()).get(slug)!;
    for (const row of await Bun.file(join(out, file)).json())
      list.set(row.claim, row.status);
  }
const table = new Map<string, Record<string, number>>();
const wrong: string[] = [];
await Promise.all(
  [...claims].map(async ([slug, list]) => {
    const { texts, pathTypes } = await loadRepository(slug);
    const links = linkFiles(texts, createReferenceResolver(pathTypes));
    const best = (a: string, b: string) => {
      let found: { weight: number; name?: string } | null = null;
      for (const [file, targets] of links)
        if (inside(file, a) && !inside(file, b))
          for (const link of targets)
            if (
              (inside(link.target, b) || inside(b, link.target)) &&
              (!found || link.weight > found.weight)
            )
              found = link;
      return found;
    };
    for (const [claim, status] of list) {
      const [, a, b] = /\(([^()]*)\) -> .*\(([^()]*)\) : /.exec(claim) ?? [];
      if (
        !a ||
        !b ||
        a === "external" ||
        b === "external" ||
        inside(a, b) ||
        inside(b, a)
      )
        continue;
      const [there, back] = [best(a, b), best(b, a)];
      const size = (link: typeof there) =>
        !link
          ? "none"
          : link.weight <= -2
            ? "nameless"
            : link.weight < 0.5
              ? "weak"
              : link.weight < 1.5
                ? "fair"
                : "strong";
      for (const key of [
        `${size(there)} | back ${size(back)}`,
        `ALL ${size(there)}`,
      ]) {
        const row =
          table.get(key) ??
          table.set(key, { yes: 0, unknown: 0, wrong: 0 }).get(key)!;
        row[status]!++;
      }
      if (status === "wrong" && there)
        wrong.push(
          `${size(there)}(${there.name}) back ${size(back)}(${back?.name}) ${slug.slice(0, 12)} ${claim}`,
        );
    }
  }),
);
for (const [key, row] of [...table].sort()) {
  const n = row.yes! + row.unknown! + row.wrong!;
  console.log(
    key.padEnd(30),
    String(n).padStart(4),
    `yes ${((100 * row.yes!) / n).toFixed(0)}% wrong ${((100 * row.wrong!) / n).toFixed(0)}%`,
  );
}
if (process.argv.includes("--wrong"))
  console.log(wrong.map((w) => w.slice(0, 230)).join("\n"));
