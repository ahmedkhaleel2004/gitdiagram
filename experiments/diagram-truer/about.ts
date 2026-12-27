// The one-line descriptions GitHub shows, saved once: they are in the prompt.
import { slugsOf, OUT } from "./load";
const file = `${OUT}/about.json`;
const known = (await Bun.file(file).exists())
  ? await Bun.file(file).json()
  : {};
await Promise.all(
  (await slugsOf("all")).map(async (slug) => {
    if (slug in known) return;
    const p = Bun.spawn([
      "gh",
      "api",
      `repos/${slug}`,
      "--jq",
      '.description // ""',
    ]);
    known[slug] = (await new Response(p.stdout).text()).trim();
  }),
);
await Bun.write(file, JSON.stringify(known, null, 1));
