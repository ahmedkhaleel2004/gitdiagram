/**
 * Sonnet 5.6 as the director, against run 1's saved Opus scripts (run.ts
 * first). Judged blind by Claude Opus 5.5 only: nothing here calls OpenAI.
 */
import Anthropic from "@anthropic-ai/sdk";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeCostUsd, claudePrice } from "~/server/anthropic-pricing";
import { createFilmWriters } from "~/server/explainer/director";
import { readRepositoryForVideo } from "~/server/explainer/repository";
import { scriptWordCount, type Script } from "~/server/explainer/script";

const OUT = join(process.cwd(), "experiments/video-opus-5-6/out");
const RUBRIC = `You judge narration scripts for a ninety-second film that explains one GitHub repository to a newcomer deciding whether it is useful to them. The scripts are labelled by letter only. You also get the repository material they were written from.
The brief they were given: 195 to 220 words in 20 to 26 beats and 8 to 10 scenes; one flowing story told by a senior engineer, opening on a moment or a problem, uses first in plain words, then how it works, then one design decision, then an ending that returns to the opening; complete spoken sentences, no feature list, no slogans; nothing the material does not support; each beat's brief names concrete real things to show.
Score each 1-10 on: story (hook, one thread, ending), voice (natural spoken English), truth (every claim supported by the material; name anything that is not), clarity (a newcomer can follow), briefs (concrete, real, varied), overall. Then rank best to worst, no ties. Be critical.
Reply with only JSON: {"scripts": {"<letter>": {"story": n, "voice": n, "truth": n, "clarity": n, "briefs": n, "overall": n, "unsupported": ["claim"], "note": "one sentence"}}, "ranking": ["<letter>"]}`;

const saved = JSON.parse(await readFile(join(OUT, "results.json"), "utf8")) as {
  rows: Array<{ repo: string; setup: string; run: number; script: Script }>;
};
const repos = [...new Set(saved.rows.map((row) => row.repo))];
const results = await Promise.all(
  repos.map(async (repo) => {
    const [username, name] = repo.split("/") as [string, string];
    const repository = await readRepositoryForVideo({ username, repo: name });
    const fresh = await Promise.all(
      (["medium", "high"] as const).map(async (effort) => {
        const writers = createFilmWriters(
          repository.prompt,
          { model: "claude-sonnet-5-6", effort },
          { images: repository.pictures },
        );
        const started = Date.now();
        const script = await writers.direct(AbortSignal.timeout(150_000));
        const { calls, costUsd } = writers.usage;
        return {
          setup: `sonnet-5.6-${effort}`,
          script,
          ms: Date.now() - started,
          words: scriptWordCount(script),
          beats: script.beats.length,
          calls,
          costUsd,
        };
      }),
    );
    const entries = [
      ...fresh,
      ...saved.rows.filter(
        (r) => r.repo === repo && r.run === 1 && r.setup !== "5.6-low",
      ),
    ]
      .map((entry) => ({ entry, order: Math.random() }))
      .sort((a, b) => a.order - b.order)
      .map(({ entry }) => entry);
    const p = repository.prompt;
    const text = `# ${repo}\n${p.description}\n\n## README\n${p.readme}\n\n## File tree\n${p.fileTree}\n\n## Source excerpts\n${p.sourceText}\n\n${entries
      .map(
        (e, i) =>
          `## Script ${"ABCD"[i]}\n${e.script.beats
            .map(
              (b, n) =>
                `${n + 1}. [${b.scene}] "${b.narration}" (brief: ${b.brief})`,
            )
            .join("\n")}\nOutro: ${e.script.outro}`,
      )
      .join("\n\n")}`;
    const m = await new Anthropic().messages
      .stream({
        model: "claude-opus-5-5",
        max_tokens: 16_000,
        system: RUBRIC,
        messages: [{ role: "user", content: text }],
      })
      .finalMessage();
    const block = m.content.find((b) => b.type === "text");
    const reply = block?.type === "text" ? block.text : "";
    const verdict = JSON.parse(
      reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1),
    ) as {
      scripts: Record<string, { overall: number; truth: number }>;
      ranking: string[];
    };
    return {
      repo,
      fresh,
      judgeUsd: claudeCostUsd(claudePrice("claude-opus-5-5")!, {
        input: m.usage.input_tokens,
        output: m.usage.output_tokens,
      }),
      key: Object.fromEntries(entries.map((e, i) => ["ABCD"[i]!, e.setup])),
      verdict,
    };
  }),
);
await writeFile(join(OUT, "sonnet.json"), JSON.stringify(results, null, 2));
const mean = (xs: number[]) =>
  +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3);
for (const setup of [
  "sonnet-5.6-medium",
  "sonnet-5.6-high",
  "5.6-medium",
  "5.5-low",
]) {
  const placed = results.map((r) => {
    const letter = Object.keys(r.key).find((l) => r.key[l] === setup)!;
    return {
      rank: r.verdict.ranking.indexOf(letter) + 1,
      ...r.verdict.scripts[letter]!,
    };
  });
  const made = results.flatMap((r) => r.fresh.filter((f) => f.setup === setup));
  console.info(
    setup,
    JSON.stringify({
      ranks: placed.map((x) => x.rank),
      overall: mean(placed.map((x) => x.overall)),
      truth: mean(placed.map((x) => x.truth)),
      ...(made.length && {
        s: mean(made.map((f) => f.ms / 1000)),
        usd: mean(made.map((f) => f.costUsd ?? NaN)),
        words: made.map((f) => f.words),
        beats: made.map((f) => f.beats),
        calls: made.map((f) => f.calls),
      }),
    }),
  );
}
console.info("judge $", mean(results.map((r) => r.judgeUsd)) * results.length);
