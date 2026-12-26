// Which checker finds what the reviewer found: its verdicts on the claims of
// the first held-out round are the labels (that round is for tuning now).
// bun --env-file=.env --conditions=react-server experiments/repo-walkthrough/checkers.ts <dir> <model> <effort> [repos]
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  Walkthrough,
  WalkthroughClaim,
} from "~/features/diagram/walkthrough";
import { readWalkthroughSource } from "~/server/walkthrough/source";
import { evidenceFor } from "~/server/walkthrough/evidence";
import { AUDIT_PROMPT, auditSchema } from "~/server/walkthrough/prompts";
import { keepReplies } from "./replies";

const [dir = "", model = "", effort = "high", most = "20"] =
  process.argv.slice(2);
await keepReplies(join(dir, "../replies"));
const PRICES: Record<string, [number, number]> = {
  "glm5.3-flash": [13.5, 45],
  gemma4: [35, 90],
  "glm5.3": [126, 390],
};
const key = (
  await Bun.file(`${process.env.HOME}/.config/gitdiagram/sarvam-api-key`).text()
).trim();
const client = new OpenAI({
  apiKey: key,
  baseURL: "https://api.sarvam.ai/v2",
  defaultHeaders: { Authorization: null, "api-subscription-key": key },
  maxRetries: 3,
  timeout: 170_000,
});
let rupees = 0;

/** Every source text of a repository, read once. */
async function textsOf(slug: string): Promise<Map<string, string>> {
  const file = join(dir, "../sources", `${slug.replace("/", "__")}.json`);
  if (!existsSync(file)) {
    const [owner, repo] = slug.split("/") as [string, string];
    const { texts } = await readWalkthroughSource(owner, repo);
    await Bun.write(file, JSON.stringify([...texts]));
  }
  return new Map(await Bun.file(file).json());
}

const rows = (
  await Promise.all(
    [1, 2, 3].map((n) =>
      Bun.file(join(dir, `review-${n}.json`))
        .json()
        .catch(() => []),
    ),
  )
)
  .flat()
  .slice(0, Number(most));
const tally = { wrongCaught: 0, wrong: 0, rightKept: 0, right: 0, failed: 0 };
const missed: string[] = [];
const votes: Record<string, { truth: unknown; holds: boolean }> = {};
await Promise.all(
  rows.map(async (row: any) => {
    const made: Walkthrough = await Bun.file(
      join(dir, "walkthrough/v1", `${row.slug}.json`),
    ).json();
    const texts = await textsOf(row.slug);
    // The cited files that were read later than the others.
    const all = [...made.flow, ...made.parts, ...made.choices, ...made.start];
    for (const path of new Set(
      all.flatMap(({ at }) => at.map(({ path }) => path)),
    ))
      if (!texts.has(path)) {
        const reply = await fetch(
          `https://raw.githubusercontent.com/${row.slug}/${made.commit}/${path}`,
        );
        if (reply.ok) texts.set(path, await reply.text());
      }
    const label = new Map(row.verdicts.map((v: any) => [v.text, v.verdict]));
    const groups: WalkthroughClaim[][] = [];
    for (let i = 0; i < all.length; i += 7) groups.push(all.slice(i, i + 7));
    await Promise.all(
      groups.map(async (group) => {
        try {
          const reply = await client.chat.completions.create({
            model,
            max_tokens: 24_000,
            reasoning_effort: effort as never,
            response_format: zodResponseFormat(auditSchema, "audit"),
            messages: [
              { role: "system", content: AUDIT_PROMPT },
              {
                role: "user",
                content: `<code>\n${evidenceFor(group, texts, [...new Set(all.flatMap(({ at }) => at.map(({ path }) => path)))])}\n</code>\n<claims>\n${group.map(({ title, text, at }, i) => `${i + 1}. ${title}: ${text} [${at.map(({ path, name }) => `${path} ${name}`).join(", ")}]`).join("\n")}\n</claims>`,
              },
            ],
          });
          const [input, output] = PRICES[model]!;
          rupees +=
            (reply.usage!.prompt_tokens * input +
              reply.usage!.completion_tokens * output) /
            1e6;
          const { verdicts } = auditSchema.parse(
            JSON.parse(reply.choices[0]!.message.content ?? ""),
          );
          group.forEach((claim, i) => {
            const truth = label.get(`${claim.title}: ${claim.text}`);
            const holds =
              verdicts.find(({ number }) => number === i + 1)?.holds ?? false;
            votes[`${row.slug}|${claim.title}: ${claim.text}`] = {
              truth,
              holds,
            };
            if (truth === "wrong") {
              tally.wrong++;
              if (!holds) tally.wrongCaught++;
              else missed.push(`${row.slug} ${claim.title}`);
            } else if (truth === "right") {
              tally.right++;
              if (holds) tally.rightKept++;
            }
          });
        } catch (error) {
          tally.failed++;
          if (tally.failed < 3) console.log(String(error).slice(0, 200));
        }
      }),
    );
  }),
);
const kept = tally.rightKept + tally.wrong - tally.wrongCaught;
console.log(
  model,
  effort,
  JSON.stringify(tally),
  `kept with an error ${((100 * (tally.wrong - tally.wrongCaught)) / kept).toFixed(1)}%`,
  `₹${(rupees / rows.length).toFixed(2)} a repository`,
);
await Bun.write(
  join(dir, `votes-${model}-${effort}.json`),
  JSON.stringify(votes, null, 1),
);
await Bun.write(
  join(dir, `missed-${model}-${effort}.json`),
  JSON.stringify(missed, null, 1),
);
process.exit(0);
