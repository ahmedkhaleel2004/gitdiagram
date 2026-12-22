// Two versions by turns, each pair a moment apart and every other pair the other
// way around, so that the provider's speed that minute is the same for both.
// bun --conditions=react-server experiments/diagram-truer/turns.ts <old tag> <new tag> <luna|deepseek> <set,...>
import { fileOf, OUT, slugsOf } from "./load";
const [before = "", after = "", model = "luna", which = ""] =
  process.argv.slice(2);
const chains = 3;
const slugs = await slugsOf(which);
const draw = (tag: string, slug: string) =>
  Bun.spawn(
    [
      "bun",
      "--conditions=react-server",
      `${import.meta.dir}/draw.ts`,
      tag,
      slug,
      model,
    ],
    {
      env: {
        ...process.env,
        ...(tag === before ? { CODE: process.env.OLD_CODE } : {}),
      },
      stdout: "ignore",
    },
  ).exited;
await Promise.all(
  Array.from({ length: chains }, async (_, chain) => {
    for (let i = chain; i < slugs.length; i += chains) {
      const pair = i % 2 ? [after, before] : [before, after];
      for (const tag of pair) await draw(tag, slugs[i]!);
    }
  }),
);
const read = async (tag: string) =>
  Promise.all(
    slugs.map((s) =>
      Bun.file(`${OUT}/runs/${tag}@${model}/${fileOf(s)}__1.json`).json(),
    ),
  );
const [old, now] = await Promise.all([read(before), read(after)]);
const median = (list: number[]) =>
  [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
for (const [name, rows] of [
  ["before", old],
  ["after", now],
] as const)
  console.log(
    model,
    name,
    rows.length,
    "runs, median: in",
    median(rows.map((r) => r.in)),
    "out",
    median(rows.map((r) => r.out)),
    "first",
    median(rows.map((r) => r.firstMs)),
    "ms, whole",
    median(rows.map((r) => r.totalMs)),
    "ms",
  );
const faster = old.filter((row, i) => now[i].totalMs < row.totalMs).length;
console.log(
  "after was faster in",
  faster,
  "of",
  slugs.length,
  "pairs; median difference",
  median(old.map((row, i) => now[i].totalMs - row.totalMs)),
  "ms",
);
