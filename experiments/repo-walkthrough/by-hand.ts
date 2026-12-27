// Surviving claims beside the whole code they cite, for reading by hand. The
// sample is drawn by a seed, before any review is seen.
// bun --conditions=react-server experiments/repo-walkthrough/by-hand.ts <dir> <claims per repo> <characters> slug ...
import { join } from "node:path";
import type { Walkthrough } from "~/features/diagram/walkthrough";
import { wholeDefinition } from "~/server/walkthrough/places";

const [dir = "", per = "3", room = "1800", ...slugs] = process.argv.slice(2);
for (const slug of slugs) {
  const made: Walkthrough = await Bun.file(
    join(dir, "walkthrough/v1", `${slug}.json`),
  ).json();
  const claims = [
    ...made.flow.map((claim, index) => ({
      ...claim,
      kind: `step ${index + 1}`,
    })),
    ...made.parts.map((claim) => ({ ...claim, kind: "part" })),
  ].sort(
    (a, b) => Bun.hash.crc32(slug + a.text) - Bun.hash.crc32(slug + b.text),
  );
  for (const { kind, title, text, at } of claims.slice(0, Number(per))) {
    console.log(`\n######## ${slug} [${kind}] ${title}: ${text}`);
    for (const { path, name, line } of at) {
      const reply = await fetch(
        `https://raw.githubusercontent.com/${slug}/${made.commit}/${path.split("/").map(encodeURIComponent).join("/")}`,
      );
      const code = wholeDefinition(await reply.text(), line, Number(room));
      console.log(`---- ${path}:${line} ${name}\n${code.text}`);
    }
  }
}
