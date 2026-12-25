import "server-only";

import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { ZodType } from "zod";

import type { Walkthrough } from "~/features/diagram/walkthrough";
import { toTaggedMessage } from "~/server/generate/format";
import {
  checkAnswer,
  createChecker,
  SECTIONS,
  tooLittle,
  type Shown,
} from "./check";
import { excerptAround } from "./places";
import {
  answerSchema,
  CHECK_PROMPT,
  checkSchema,
  PLAN_PROMPT,
  planSchema,
  WALKTHROUGH_VERSION,
  WRITE_PROMPT,
} from "./prompts";
import { NoWalkthrough, type WalkthroughSource } from "./source";

// One model writes, another checks, both paid from the Sarvam credit. In
// rupees for a million tokens (docs.sarvam.ai, and what the bills say).
const MODELS = {
  writer: {
    id: "deepseekv4.1-flash-1214",
    input: 14,
    cached: 0.25,
    output: 55,
  },
  checker: { id: "glm5.3-flash", input: 13.5, cached: 2.5, output: 45 },
};
type Role = keyof typeof MODELS;

const LISTED_FILES = 320;
const CODE_CHARACTERS = 150_000;
const MAX_FILES = 16;
const FILE_CHARACTERS = 18_000;
const TIMEOUT_MS = 170_000;
const TRIES = 3;

export interface Spending {
  rupees: number;
  inputTokens: number;
  outputTokens: number;
}

function createAsker(apiKey: string, spent: Spending, signal?: AbortSignal) {
  const client = new OpenAI({
    apiKey,
    baseURL: "https://api.sarvam.ai/v2",
    defaultHeaders: { Authorization: null, "api-subscription-key": apiKey },
    maxRetries: 0,
    timeout: TIMEOUT_MS,
  });
  return async function ask<T>(params: {
    role: Role;
    system: string;
    user: string;
    schema: ZodType<T>;
    effort: "none" | "low" | "high";
    maxTokens: number;
  }): Promise<T> {
    const model = MODELS[params.role];
    for (let attempt = 1; ; attempt++) {
      try {
        const reply = await client.chat.completions.create(
          {
            model: model.id,
            max_tokens: params.maxTokens,
            reasoning_effort: params.effort,
            response_format: zodResponseFormat(params.schema, "answer"),
            messages: [
              { role: "system", content: params.system },
              { role: "user", content: params.user },
            ],
          },
          { signal },
        );
        const usage = reply.usage;
        if (usage) {
          const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
          spent.inputTokens += usage.prompt_tokens;
          spent.outputTokens += usage.completion_tokens;
          spent.rupees +=
            ((usage.prompt_tokens - cached) * model.input +
              cached * model.cached +
              usage.completion_tokens * model.output) /
            1e6;
        }
        return params.schema.parse(
          JSON.parse(reply.choices[0]?.message.content ?? ""),
        );
      } catch (error) {
        signal?.throwIfAborted();
        // A refusal (a wrong key, no credit) stays one.
        const status = error instanceof OpenAI.APIError ? error.status : 0;
        const passes = !status || status === 429 || status >= 500;
        if (!passes || attempt >= TRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, 8_000 * attempt));
      }
    }
  };
}

const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+(?=[A-Z`"])/);

/** The files the plan asked for, then the weightiest, within the budget. */
function chooseFiles(
  source: WalkthroughSource,
  wanted: ReadonlyArray<{ path: string; names: string[] }>,
): Shown["files"] {
  const names = new Map<string, string[]>();
  for (const { path, names: asked } of wanted)
    if (source.texts.has(path)) names.set(path, asked);
  for (const path of source.ranked) {
    if (names.size >= 10) break;
    if (!names.has(path)) names.set(path, []);
  }
  const chosen = [...names].slice(0, MAX_FILES);
  let left = CODE_CHARACTERS;
  return chosen.map(([path, asked], index) => {
    const whole = source.texts.get(path)!;
    const share = Math.max(left / (chosen.length - index), FILE_CHARACTERS / 2);
    const shown = excerptAround(whole, asked, Math.min(share, FILE_CHARACTERS));
    left -= shown.length;
    return { path, whole, shown };
  });
}

export async function writeWalkthroughOf(params: {
  slug: string;
  source: WalkthroughSource;
  apiKey: string;
  signal?: AbortSignal;
  spent?: Spending;
}): Promise<{
  walkthrough: Walkthrough;
  spent: Spending;
  dropped: string[];
  changed: string[];
}> {
  const { source } = params;
  const spent = params.spent ?? { rupees: 0, inputTokens: 0, outputTokens: 0 };
  const ask = createAsker(params.apiKey, spent, params.signal);
  const about = `${params.slug}${source.description ? `: ${source.description}` : ""}`;

  const plan = await ask({
    role: "writer",
    system: PLAN_PROMPT,
    user: toTaggedMessage({
      repository: about,
      readme: source.readme,
      map: source.map,
      folders: source.folders.join("\n"),
      files: source.ranked.slice(0, LISTED_FILES).join("\n"),
    }),
    schema: planSchema,
    effort: "none",
    maxTokens: 3_000,
  });
  if (!plan.isSoftware) throw new NoWalkthrough("not a program or library");

  await source.readMore(plan.files.map(({ path }) => path));
  const files = chooseFiles(source, plan.files);
  const code = files
    .map(({ path, shown }, index) => `FILE ${index + 1}: ${path}\n${shown}`)
    .join("\n\n");
  const shown = { files, readme: source.readme };
  const answer = await ask({
    role: "writer",
    system: WRITE_PROMPT,
    user: toTaggedMessage({
      repository: about,
      readme: source.readme,
      map: source.map,
      code,
      path: plan.question,
    }),
    schema: answerSchema,
    effort: "low",
    maxTokens: 14_000,
  });
  const { draft, dropped } = checkAnswer(answer, shown);
  const little = tooLittle(draft);
  if (little) throw new Error(`Too little can be backed: ${little}.`);

  // Another model reads the same code with only the sentences in hand, half of
  // them at a time: over a long list it grows careless.
  const numberOf = new Map(files.map(({ path }, index) => [path, index + 1]));
  const claims = [
    { id: "opening", title: "The whole system", at: "", text: draft.opening },
    ...SECTIONS.flatMap((section) =>
      draft[section].map(({ title, text, at }, index) => ({
        id: `${section}-${index + 1}`,
        title,
        at: ` [${at.map(({ path, name }) => `file ${numberOf.get(path)} ${name}`).join(", ")}]`,
        text,
      })),
    ),
  ];
  let count = 0;
  const listed = claims.map((claim) => ({
    ...claim,
    sentences: sentencesOf(claim.text).map((text) => ({
      number: ++count,
      text,
    })),
  }));
  type Verdict = ReturnType<typeof checkSchema.parse>["verdicts"][number];
  const verdictOf = new Map<number, Verdict>();
  const check = async (part: typeof listed) => {
    // It leaves some out now and then: those are asked again, once.
    for (let round = 0; round < 2; round++) {
      const open = part.filter(({ sentences }) =>
        sentences.some(({ number }) => !verdictOf.has(number)),
      );
      if (!open.length) return;
      const { verdicts } = await ask({
        role: "checker",
        system: CHECK_PROMPT,
        user: toTaggedMessage({
          repository: about,
          readme: source.readme,
          code,
          claims: open
            .map(
              ({ title, at, sentences }) =>
                `${title}${at}\n${sentences.map(({ number, text }) => `  ${number}. ${text}`).join("\n")}`,
            )
            .join("\n"),
        }),
        schema: checkSchema,
        effort: "high",
        maxTokens: 24_000,
      });
      for (const verdict of verdicts) verdictOf.set(verdict.number, verdict);
    }
  };
  const half = Math.ceil(listed.length / 2);
  await Promise.all([check(listed.slice(0, half)), check(listed.slice(half))]);

  const { problemWith } = createChecker(shown);
  const changed: string[] = [];
  /** The text as the checker leaves it; null when its first sentence goes. */
  const settled = (id: string): string | null => {
    const kept: string[] = [];
    const { sentences } = listed.find((claim) => claim.id === id)!;
    for (const [index, { number, text }] of sentences.entries()) {
      const found = verdictOf.get(number);
      if (found?.verdict === "right") {
        kept.push(text);
        continue;
      }
      const fixed = found?.verdict === "fix" ? found.text.trim() : "";
      const problem = !found
        ? "not checked"
        : found.verdict === "drop"
          ? found.doubt
          : problemWith(fixed);
      if (!problem) {
        changed.push(`${id}: ${text} => ${fixed}`);
        kept.push(fixed);
        continue;
      }
      dropped.push(`${id}: ${text} (${problem})`);
      // The rest of a claim leans on how it starts.
      if (!index) return null;
    }
    return kept.join(" ");
  };
  const kept = (section: (typeof SECTIONS)[number]) =>
    draft[section].flatMap((claim, index) => {
      const text = settled(`${section}-${index + 1}`);
      return text ? [{ ...claim, text }] : [];
    });
  const final = {
    opening: settled("opening") ?? "",
    flowTitle: draft.flowTitle,
    flow: kept("flow"),
    parts: kept("parts"),
    choices: kept("choices"),
    start: kept("start"),
  };
  const left = tooLittle(final);
  if (left)
    throw new Error(
      `Too little is left after the check: ${left} (${dropped.at(-1)}).`,
    );
  return {
    walkthrough: {
      version: WALKTHROUGH_VERSION,
      commit: source.commit,
      writtenAt: new Date().toISOString(),
      model: MODELS.writer.id,
      ...final,
    },
    spent,
    dropped,
    changed,
  };
}
