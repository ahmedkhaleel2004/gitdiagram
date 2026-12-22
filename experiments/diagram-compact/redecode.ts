// Reads saved answers again with the current code, without asking the model.
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { decode } from "./decode";
const root = join(import.meta.dir, "out");
for (const arm of process.argv.slice(2))
  for (const run of await readdir(join(root, "runs", arm))) {
    const dir = join(root, "runs", arm, run);
    const row = await Bun.file(join(dir, "result.json")).json();
    const text = await Bun.file(join(dir, "response.txt")).text();
    if (!text) continue;
    delete row.failure;
    try {
      const { graph, dropped } = decode(
        text,
        await Bun.file(
          join(root, "prompts", arm.split("@")[0]!, `${run.slice(0, -3)}.json`),
        ).json(),
      );
      Object.assign(row, {
        nodes: graph.nodes.length,
        edges: graph.edges.length,
        dropped,
      });
      await Bun.write(join(dir, "graph.json"), JSON.stringify(graph));
    } catch (error) {
      row.failure = String((error as Error).message).slice(0, 200);
    }
    await Bun.write(join(dir, "result.json"), JSON.stringify(row));
  }
