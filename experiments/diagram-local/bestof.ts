// Would drawing N candidates and keeping the best help? Picks with what production has at that
// moment (the CORE MODULES marked in the prompt, the references it read), never with the answer key.
// bun bestof.ts <arm> <N>: writes <arm>-best<N>, one pick from every group of N samples, for score.ts
import { mkdir, readdir, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
const [arm = "", many = "3"] = process.argv.slice(2);
const root = join(process.env.BENCH!, "experiments/diagram-compact/out");
const n = Number(many);
const inside = (p: string, f: string) => p === f || p.startsWith(`${f}/`);
function starred(user: string, tree: string[]): string[] {
  const found: string[] = [];
  let folder = "";
  for (const line of user.split("\n")) {
    const head = /^\[([^\]]*)\]/.exec(line);
    if (head) folder = head[1]!.replace(/\/$/, "");
    for (const m of line.matchAll(
      /(?:^|\s)\*?([\w./@-]+)\*|(?:^|\s)\*([\w./@-]+)/g,
    )) {
      const name = (m[1] ?? m[2])!;
      const full = [folder ? `${folder}/${name}` : name, name].find((p) =>
        tree.includes(p),
      );
      const match = full ?? tree.filter((p) => p.endsWith(`/${name}`))[0];
      if (match && !found.includes(match)) found.push(match);
    }
  }
  return found;
}
const runs = await readdir(join(root, "runs", arm));
const slugs = [...new Set(runs.map((r) => r.replace(/__\d+$/, "")))];
const to = join(root, "runs", `${arm}-best${n}`);
await rm(to, { recursive: true, force: true });
await mkdir(to, { recursive: true });
for (const slug of slugs) {
  const prompt = await Bun.file(
    join(root, "prompts/final", `${slug}.json`),
  ).json();
  const core = starred(prompt.user, prompt.fileTree.split("\n"));
  const refs = Object.entries(prompt.evidence.references) as Array<
    [string, string[]]
  >;
  const samples = runs.filter((r) => r.startsWith(`${slug}__`)).sort();
  for (let g = 0; g * n + n <= samples.length; g++) {
    let best = { score: -1, run: "" };
    for (const run of samples.slice(g * n, g * n + n)) {
      const file = Bun.file(join(root, "runs", arm, run, "graph.json"));
      if (!(await file.exists())) continue;
      const graph = await file.json();
      const at = new Map<string, string | null>(
        graph.nodes.map((x: any) => [x.id, x.path]),
      );
      const covered = core.filter((m) =>
        [...at.values()].some(
          (p) =>
            p &&
            (inside(m, p) || inside(p, m)) &&
            p.split("/").length >= m.split("/").length - 1,
        ),
      ).length;
      const names = (a: string, b: string) =>
        refs.some(([f, t]) => inside(f, a) && t.some((x) => inside(x, b)));
      let good = 0,
        all = 0;
      for (const e of graph.edges) {
        const [a, b] = [at.get(e.from), at.get(e.to)];
        if (!a || !b) continue;
        all++;
        if (a === b || names(a, b)) good++;
      }
      const score =
        covered / Math.max(1, core.length) + 0.5 * (good / Math.max(1, all));
      if (score > best.score) best = { score, run };
    }
    if (g === 0)
      console.log(
        slug.padEnd(28),
        "marked files",
        core.length,
        "picked",
        best.run.slice(-1),
      );
    if (best.run)
      await symlink(
        join(root, "runs", arm, best.run),
        join(to, `${slug}__${g + 1}`),
      );
  }
}
