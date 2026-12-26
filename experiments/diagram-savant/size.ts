import expected from "./expected.json";
import { loadRepository } from "./repos";
for (const slug of Object.keys(expected)) {
  const repo = await loadRepository(slug);
  await Bun.write(
    "out/" + slug.replace("/", "__") + ".src",
    Array.from(
      repo.texts,
      ([p, t]) => "FILE " + JSON.stringify(p) + "\n" + t + "\nEND FILE",
    ).join("\n\n"),
  );
}
