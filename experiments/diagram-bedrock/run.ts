// The production diagram request on the open models AWS lets this account call.
// BEDROCK_TOKEN=... bun --conditions=react-server run.ts <samples> <repo filter|all> <model,model>
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  architectureOutputSchema,
  expandArchitectureGraph,
} from "~/server/generate/architecture-output";
import {
  buildFileTreeLookup,
  isRepairableWithoutRetry,
  normalizeKnownGraphPaths,
  stripUnknownGraphPaths,
  validateDiagramGraph,
} from "~/server/generate/graph";
import { applyEdgeEvidence } from "~/server/generate/edge-evidence";
import { wellFormedText } from "~/server/generate/openai";
import { SYSTEM_ARCHITECTURE_PROMPT } from "~/server/generate/prompts";

const [samples = "1", filter = "all", models = ""] = process.argv.slice(2);
// LABEL names the output folder, EFFORT and NUDGE vary the gpt-oss request.
const EFFORT = (process.env.EFFORT ?? "low") as "low" | "medium" | "high";
const NUDGE = process.env.NUDGE
  ? "\n\nCover the whole repository. Before you answer, list every main folder and source file in the index and give each distinct responsibility its own node. A repository with more than about 30 source files needs 18 to 28 nodes, a smaller one 8 to 18. A diagram with too few nodes is a failed answer. Copy every path exactly from file_tree."
  : "";
// gpt-oss ignores response_format here (it puts "**" before the JSON), so it is
// told the schema instead.
const RESPONSE_FORMAT = zodResponseFormat(
  architectureOutputSchema,
  "repository_architecture",
);
const TOLD_SCHEMA = `${SYSTEM_ARCHITECTURE_PROMPT}

Reply with one JSON object and nothing else, no Markdown. It must match this JSON Schema:
${JSON.stringify(RESPONSE_FORMAT.json_schema.schema)}${NUDGE}`;
const client = new OpenAI({
  apiKey: process.env.BEDROCK_TOKEN,
  baseURL:
    process.env.BEDROCK_URL ?? "https://bedrock-mantle.us-east-1.api.aws/v1",
  maxRetries: 0,
  timeout: 90_000,
});
const saved = join(import.meta.dir, "../diagram-savant/out/runs/luna");
const repos = (await readdir(saved)).filter(
  (name) => name.endsWith("__1") && (filter === "all" || name.includes(filter)),
);

async function once(model: string, repo: string, sample: number) {
  const prompt = await Bun.file(join(saved, repo, "prompt.txt")).text();
  const started = performance.now();
  const row: Record<string, unknown> = { model, repo, sample };
  const told = model.includes("gpt-oss");
  let text = "";
  let first = 0;
  let accepted: unknown;
  try {
    const stream = await client.chat.completions.create({
      model,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 12_000,
      ...(told
        ? { reasoning_effort: EFFORT }
        : { response_format: RESPONSE_FORMAT }),
      messages: [
        {
          role: "system",
          content: told ? TOLD_SCHEMA : SYSTEM_ARCHITECTURE_PROMPT + NUDGE,
        },
        { role: "user", content: wellFormedText(prompt) },
      ],
    });
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        first ||= performance.now() - started;
        text += delta;
      }
      if (chunk.usage)
        Object.assign(row, {
          in: chunk.usage.prompt_tokens,
          out: chunk.usage.completion_tokens,
        });
    }
    const parsed = architectureOutputSchema.parse(JSON.parse(text));
    const tree = buildFileTreeLookup(
      /<file_tree>\n([\s\S]*?)\n<\/file_tree>/.exec(prompt)![1]!,
    );
    const graph = normalizeKnownGraphPaths(
      expandArchitectureGraph(parsed.graph),
      tree,
    );
    const check = validateDiagramGraph(graph, tree);
    // Production's own order: paths it can drop cost no second call.
    row.repairable = isRepairableWithoutRetry(check.issues);
    if (check.valid || row.repairable) {
      const { context: _, sources } = await Bun.file(
        join(saved, "../..", `${repo.slice(0, -3)}.json`),
      ).json();
      accepted = applyEdgeEvidence(
        row.repairable ? stripUnknownGraphPaths(graph, tree).graph : graph,
        { readPaths: sources.readPaths, references: sources.references },
        tree,
      ).graph;
    } else row.failure = "needs a repair call";
    Object.assign(row, {
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      issues: check.issues.map((issue) => issue.category),
    });
  } catch (error) {
    row.error = String((error as Error).message).slice(0, 220);
  }
  row.firstMs = Math.round(first);
  row.totalMs = Math.round(performance.now() - started);
  const dir = join(
    import.meta.dir,
    "out",
    process.env.LABEL ?? model,
    `${repo.slice(0, -1)}${sample}`,
  );
  await mkdir(dir, { recursive: true });
  if (row.error) row.failure = row.error;
  await writeFile(join(dir, "response.txt"), text);
  if (accepted)
    await writeFile(join(dir, "graph.json"), JSON.stringify(accepted));
  await writeFile(join(dir, "result.json"), JSON.stringify(row));
  console.log(JSON.stringify(row));
}

const jobs = Array.from({ length: Number(samples) }, (_, i) => i + 1).flatMap(
  (sample) =>
    repos.flatMap((repo) =>
      models.split(",").map((model) => () => once(model, repo, sample)),
    ),
);
await Promise.all(
  Array.from({ length: 12 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }),
);
