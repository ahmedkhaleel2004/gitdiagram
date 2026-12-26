// The last check alone, on explanations already written and reviewed: does it
// strike out what the reviewer called a wrong place, and what else goes?
// bun --conditions=react-server experiments/repo-walkthrough/places.ts <dir>
import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { join } from "node:path";
import type {
  Walkthrough,
  WalkthroughClaim,
} from "~/features/diagram/walkthrough";
import { evidenceFor } from "~/server/walkthrough/evidence";
import { auditSchema, PLACE_PROMPT } from "~/server/walkthrough/prompts";
import { keepReplies } from "./replies";

const [dir = ""] = process.argv.slice(2);
await keepReplies(join(dir, "../replies"));
const key = (
  await Bun.file(`${process.env.HOME}/.config/gitdiagram/sarvam-api-key`).text()
).trim();
const client = new OpenAI({
  apiKey: key,
  baseURL: "https://api.sarvam.ai/v2",
  defaultHeaders: { Authorization: null, "api-subscription-key": key },
  maxRetries: 2,
  timeout: 150_000,
});
let rupees = 0;
const rows = (
  await Promise.all(
    [1, 2].map((n) => Bun.file(join(dir, `review-${n}.json`)).json()),
  )
).flat();
const tally: Record<string, [number, number]> = {};
await Promise.all(
  rows.map(async (row) => {
    const made: Walkthrough = await Bun.file(
      join(dir, "walkthrough/v1", `${row.slug}.json`),
    ).json();
    const texts = new Map<string, string>();
    const groups: Array<[WalkthroughClaim[], boolean]> = [
      [made.flow, true],
      [made.parts, false],
      [made.start, false],
    ];
    const paths = new Set(
      groups.flatMap(([claims]) =>
        claims.flatMap(({ at }) => at.map(({ path }) => path)),
      ),
    );
    await Promise.all(
      [...paths].map(async (path) => {
        const reply = await fetch(
          `https://raw.githubusercontent.com/${row.slug}/${made.commit}/${path.split("/").map(encodeURIComponent).join("/")}`,
        );
        if (reply.ok) texts.set(path, await reply.text());
      }),
    );
    await Promise.all(
      groups.map(async ([claims, isFlow]) => {
        if (!claims.length) return;
        const reply = await client.chat.completions.create({
          model: "glm5.3-flash",
          max_tokens: 24_000,
          reasoning_effort: "high",
          response_format: zodResponseFormat(auditSchema, "answer"),
          messages: [
            { role: "system", content: PLACE_PROMPT },
            {
              role: "user",
              content: `<code>\n${evidenceFor(claims, texts, [...paths])}\n</code>\n<claims>\n${claims
                .map(
                  ({ title, text, at }, index) =>
                    `${index + 1}. ${isFlow ? "(step) " : ""}${title}: ${text} [${at.map(({ path, name }) => `${path} ${name}`).join(", ")}]`,
                )
                .join("\n")}\n</claims>`,
            },
          ],
        });
        rupees +=
          (reply.usage!.prompt_tokens * 13.5 +
            reply.usage!.completion_tokens * 45) /
          1e6;
        const { verdicts } = auditSchema.parse(
          JSON.parse(reply.choices[0]!.message.content ?? ""),
        );
        claims.forEach((claim, index) => {
          const said = `${claim.title}: ${claim.text}`;
          const review = row.verdicts.find(
            (verdict: { text: string }) => verdict.text === said,
          );
          const label =
            review?.verdict === "wrong" ? review.error : review?.verdict;
          const found = verdicts.find(({ number }) => number === index + 1);
          const count = (tally[label] ??= [0, 0]);
          count[1]++;
          if (!found?.holds) count[0]++;
          if (review?.verdict === "wrong")
            console.log(
              found?.holds ? "KEPT  " : "STRUCK",
              label,
              row.slug,
              said.slice(0, 90),
              "|",
              found?.against,
            );
        });
      }),
    );
  }),
);
console.log(
  "struck of all, by the reviewer's verdict",
  JSON.stringify(tally),
  `₹${(rupees / rows.length).toFixed(2)} a repository`,
);
process.exit(0);
