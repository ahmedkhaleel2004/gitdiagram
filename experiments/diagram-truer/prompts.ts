// Saves what the code in CODE (this checkout by default) would ask for each repository.
// bun --conditions=react-server experiments/diagram-truer/prompts.ts <tag> <set,...>
import { fileOf, OUT, prepare, slugsOf } from "./load";
const [tag = "", which = "all", part = "0/1"] = process.argv.slice(2);
const [mine, parts] = part.split("/").map(Number) as [number, number];
const slugs = (await slugsOf(which)).filter((_, i) => i % parts === mine);
for (const slug of slugs) {
  const p = await prepare(slug);
  const { map } = p.evidence;
  await Bun.write(
    `${OUT}/prompts/${tag}/${fileOf(slug)}.json`,
    JSON.stringify({
      system: p.system,
      user: p.evidence.prompt,
      map: { ...map, links: [...map.links] },
      fileTree: p.data.fileTree,
      kept: p.kept,
      unpackMs: Math.round(p.unpackMs),
      mapMs: Math.round(p.mapMs),
    }),
  );
  console.log(
    slug.padEnd(40),
    `kept ${p.kept} read ${p.evidence.readPaths.length} map ${map.text.length} prompt ${p.evidence.prompt.length} unpack ${p.unpackMs.toFixed(0)} map ${p.mapMs.toFixed(0)} ms`,
  );
}
