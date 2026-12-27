// What drawing an old diagram again costs, with today's pipeline and nothing
// stored: the reading and the one model call (DeepSeek on Sarvam) of a run.
// bun --env-file=.env --conditions=react-server experiments/repo-walkthrough/redraw-cost.ts owner/repo ...
import { architectureRequestSchema } from "~/server/generate/architecture-output";
import { getGithubData } from "~/server/generate/github";
import { getArchitecturePrompt } from "~/server/generate/prompts";
import { readingWorth } from "~/server/generate/repository-context";
import { readRepositoryEvidence } from "~/server/generate/repository-evidence";
import { streamSarvam } from "~/server/generate/sarvam";

const apiKey = (
  await Bun.file(`${process.env.HOME}/.config/gitdiagram/sarvam-api-key`).text()
).trim();
const rows: Array<{ ms: number; usd: number }> = [];
for (const slug of process.argv.slice(2)) {
  const [username, repo] = slug.split("/") as [string, string];
  const started = Date.now();
  try {
    const githubData = await getGithubData(
      username,
      repo,
      undefined,
      undefined,
      { keepFromArchive: readingWorth },
    );
    const evidence = await readRepositoryEvidence({
      username,
      repo,
      githubData,
    });
    const stream = streamSarvam({
      apiKey,
      model: "deepseekv4.1-flash-1214",
      systemPrompt: getArchitecturePrompt(evidence.isSmall),
      userPrompt: evidence.prompt,
      schema: architectureRequestSchema(evidence.isSmall),
      schemaName: "architecture",
    });
    let next = await stream.next();
    while (!next.done) next = await stream.next();
    const usage = next.value!;
    const usd = (usage.inputTokens * 14 + usage.outputTokens * 55) / 1e6 / 92.6;
    rows.push({ ms: Date.now() - started, usd });
    console.log(slug, `${Date.now() - started} ms, $${usd.toFixed(5)}`);
  } catch (error) {
    console.log(slug, "failed", String(error).slice(0, 120));
  }
}
const mean = (pick: (row: (typeof rows)[number]) => number) =>
  rows.reduce((sum, row) => sum + pick(row), 0) / rows.length;
console.log(
  `${rows.length} drawn, mean ${Math.round(mean(({ ms }) => ms))} ms, $${mean(({ usd }) => usd).toFixed(5)}`,
);
process.exit(0);
