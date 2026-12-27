/**
 * Endings and names (2026-12-22): the same repositories scripted with the
 * previous prompt and with the one that closes the film and says how names
 * are pronounced. Two judges then compare the two scripts blind.
 *
 *   bun --conditions=react-server experiments/video-ending/run.ts [owner/repo ...]
 *
 * Needs ANTHROPIC_API_KEY, OPENAI_API_KEY and GitHub credentials. About $0.25
 * a repository. Output lands in experiments/video-ending/out (ignored by git).
 */
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFilmWriters } from "~/server/explainer/director";
import { premiumPlanner } from "~/server/explainer/planner";
import { readRepositoryForVideo } from "~/server/explainer/repository";
import { scriptWordCount, type Script } from "~/server/explainer/script";
import { SHOT_SYSTEM } from "~/server/explainer/shot-prompt";

const ROOT = join(process.cwd(), "experiments", "video-ending");
const OUT = join(ROOT, "out");
const REPOS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "xtofs/alegria",
      "lichess-org/lila",
      "gpundt456/ai-tiktok-shop-content-automation",
      "shester1kov/testgen",
      "nginx/nginx",
      "pmndrs/zustand",
    ];
const VARIANTS = {
  previous: (await readFile(join(ROOT, "previous-prompt.txt"), "utf8")).trim(),
  closing: SHOT_SYSTEM,
};
type Variant = keyof typeof VARIANTS;

const JUDGE = `Two narrators wrote the script of a short narrated film about the same GitHub repository. The script is spoken; the outro line then shows silently on the last card. Judge as a newcomer deciding whether the project is useful to them.
"ending": which film ends better? One that feels finished and leaves you knowing what the project gives you beats one that stops abruptly inside a detail; a padded or generic recap is worse than either.
"whole": which film is better overall?
Reply with only JSON: {"ending":"A"|"B","whole":"A"|"B","why":"one sentence"}`;

const story = (script: Script) =>
  script.beats.map((beat) => beat.narration).join(" ");

/** Each judge sees the pair in both orders, so neither place is favoured. */
async function judge(
  repo: string,
  scripts: Record<Variant, Script>,
  order: Variant[],
) {
  const text = `Repository: ${repo}\n\n${order
    .map(
      (id, i) =>
        `## Film ${"AB"[i]}\n${story(scripts[id])}\nOutro card: ${scripts[id].outro}`,
    )
    .join("\n\n")}`;
  const ask = {
    opus: async () => {
      const message = await new Anthropic().messages.create({
        model: "claude-opus-5-5",
        max_tokens: 4_000,
        system: JUDGE,
        messages: [{ role: "user", content: text }],
      });
      return message.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
    },
    sol: async () => {
      const response = await new OpenAI().responses.create({
        model: "gpt-6.2-sol",
        instructions: JUDGE,
        input: text,
        reasoning: { effort: "low" },
        store: false,
      });
      return response.output_text;
    },
  };
  return Promise.all(
    Object.entries(ask).map(async ([name, run]) => {
      const reply = await run();
      const verdict = JSON.parse(
        reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1),
      ) as { ending: "A" | "B"; whole: "A" | "B"; why: string };
      const pick = (letter: "A" | "B") => order["AB".indexOf(letter)];
      return `${name}: ending ${pick(verdict.ending)}, whole ${pick(verdict.whole)}. ${verdict.why}`;
    }),
  );
}

await mkdir(OUT, { recursive: true });
const report = await Promise.all(
  REPOS.map(async (slug) => {
    const [username, repo] = slug.split("/") as [string, string];
    const repository = await readRepositoryForVideo({ username, repo });
    const lines = [`## ${slug}`];
    const scripts = Object.fromEntries(
      await Promise.all(
        Object.entries(VARIANTS).map(async ([id, system]) => {
          const file = join(OUT, `${username}__${repo}.${id}.json`);
          // The previous prompt's script is written once and kept, so every
          // new wording is judged against the same film.
          const kept =
            id === "previous" &&
            (await readFile(file, "utf8").catch(() => null));
          if (kept) return [id, JSON.parse(kept) as Script] as const;
          const writers = createFilmWriters(
            repository.prompt,
            premiumPlanner(),
            { images: repository.pictures, system },
          );
          const script = await writers.direct();
          await writeFile(file, JSON.stringify(script, null, 2));
          const scenes = new Set(script.beats.map((beat) => beat.scene)).size;
          lines.push(
            `### ${id} (${scriptWordCount(script)} words, ${script.beats.length} beats, ${scenes} scenes, $${writers.usage.costUsd?.toFixed(2)}, ${writers.usage.calls} calls)`,
            `say: ${JSON.stringify(script.say)}`,
            story(script),
            `Outro: ${script.outro}`,
          );
          return [id, script] as const;
        }),
      ),
    ) as Record<Variant, Script>;
    lines.push(
      ...(
        await Promise.all([
          judge(slug, scripts, ["previous", "closing"]),
          judge(slug, scripts, ["closing", "previous"]),
        ])
      ).flat(),
    );
    return lines.join("\n");
  }),
);
await writeFile(join(OUT, "report.md"), report.join("\n\n"));
console.log(report.join("\n\n"));
