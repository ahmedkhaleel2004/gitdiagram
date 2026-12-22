// Which file each folder of a saved answer would open:
// bun --conditions=react-server experiments/diagram-truer/leads.ts <tag@model> <reading> <set,...>
import { clearLead, leadingFiles } from "~/server/generate/folder-lead";
import { readingRules } from "~/server/generate/repository-context";
import { fileOf, OUT, slugsOf } from "./load";
import { readingOf } from "./read";
const [arm = "", reading = "", which = ""] = process.argv.slice(2);
let all = 0;
let led = 0;
for (const slug of await slugsOf(which)) {
  const graph = await Bun.file(
    `${OUT}/runs/${arm}/${fileOf(slug)}__1.graph.json`,
  )
    .json()
    .catch(() => null);
  if (!graph) continue;
  const { map } = await Bun.file(
    `${OUT}/prompts/${arm.split("@")[0]}/${fileOf(slug)}.json`,
  ).json();
  const { pathTypes, sizes } = await readingOf(reading, slug);
  const { isSource } = readingRules(pathTypes);
  const links = new Map<string, never[]>(map.links);
  const users = new Map<string, string[]>();
  for (const [file, list] of map.links)
    for (const { target } of list)
      (users.get(target) ?? users.set(target, []).get(target)!).push(file);
  const files = [...pathTypes].flatMap(([p, t]) =>
    t === "blob" && isSource(p) ? [p] : [],
  );
  const lines: string[] = [];
  for (const { path, label } of graph.nodes) {
    if (!path || pathTypes.get(path) !== "tree") continue;
    all++;
    const inside = files.filter(
      (f) =>
        f.startsWith(`${path}/`) &&
        !map.entries.some(
          (e: string) =>
            e.startsWith(`${path}/`) && (f === e || f.startsWith(`${e}/`)),
        ),
    );
    const leads = leadingFiles({
      folder: `${path}/`,
      files: inside,
      size: (p) => sizes.get(p) ?? 0,
      users,
      links,
      isFiller: () => false,
    });
    const lead = clearLead(leads, label);
    if (lead) led++;
    lines.push(
      `   ${label} [${path}] ${inside.length} -> ${
        lead
          ? lead.slice(path.length + 1)
          : `FOLDER (${leads
              .slice(0, 3)
              .map((l) => `${l.path.split("/").at(-1)} ${l.score.toFixed(1)}`)
              .join(", ")})`
      }`,
    );
  }
  if (process.argv.includes("--list"))
    console.log(slug, `\n${lines.join("\n")}`);
}
console.log(arm, `${led} of ${all} folders get a file`);
