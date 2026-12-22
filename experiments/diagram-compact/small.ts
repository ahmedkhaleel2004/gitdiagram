// The small repositories: arrows written, what the site keeps of them, and how
// many diagrams the route refuses for having almost none.
// bun --conditions=react-server experiments/diagram-compact/small.ts <arm> ... [--repos]
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isBarelyConnected } from "~/server/generate/graph-connections";
import { decode } from "./decode";
import split from "./split.json";

const root = join(import.meta.dir, "out");
const perRepo = process.argv.includes("--repos");
for (const arm of process.argv.slice(2).filter((a) => !a.startsWith("--"))) {
  const total = {
    runs: 0,
    failed: 0,
    refused: 0,
    nodes: 0,
    written: 0,
    kept: 0,
    input: 0,
    output: 0,
    cost: 0,
  };
  const ms: number[] = [];
  for (const slug of split.small) {
    const line: string[] = [];
    for (let sample = 1; sample < 10; sample++) {
      const name = slug.replace("/", "__");
      const dir = join(root, "runs", arm, `${name}__${sample}`);
      if (!existsSync(join(dir, "result.json"))) continue;
      const row = await Bun.file(join(dir, "result.json")).json();
      const text = await Bun.file(join(dir, "response.txt")).text();
      total.runs++;
      total.input += row.in;
      total.output += row.out;
      total.cost += row.inr ?? row.usd;
      ms.push(row.totalMs);
      try {
        const prompt = await Bun.file(
          join(root, "prompts", arm.split("@")[0]!, `${name}.json`),
        ).json();
        const answer = JSON.parse(text);
        const written = (answer.edges ?? answer.graph.edges).length;
        const { graph } = decode(text, prompt);
        const refused = isBarelyConnected(graph);
        total.refused += Number(refused);
        total.nodes += graph.nodes.length;
        total.written += written;
        total.kept += graph.edges.length;
        line.push(
          `${graph.nodes.length}n ${written}>${graph.edges.length}${refused ? " REFUSED" : ""}`,
        );
      } catch (error) {
        total.failed++;
        line.push(`FAILED ${String((error as Error).message).slice(0, 60)}`);
      }
    }
    if (perRepo)
      console.log("  ", slug.slice(0, 44).padEnd(45), line.join(" | "));
  }
  const n = total.runs || 1;
  console.log(
    arm.padEnd(38),
    `runs ${total.runs} failed ${total.failed} refused ${total.refused} nodes ${(total.nodes / n).toFixed(1)} written ${(total.written / n).toFixed(1)} kept ${(total.kept / n).toFixed(1)} in ${(total.input / n).toFixed(0)} out ${(total.output / n).toFixed(0)} median ${(ms.sort((a, b) => a - b)[ms.length >> 1]! / 1000).toFixed(1)}s cost ${(total.cost / n).toFixed(5)}`,
  );
}
