import "server-only";

import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { ZodType } from "zod";

import type {
  Walkthrough,
  WalkthroughClaim,
} from "~/features/diagram/walkthrough";
import { toTaggedMessage } from "~/server/generate/format";
import { checkAnswer, tooLittle, withoutStrays, type Shown } from "./check";
import { evidenceFor } from "./evidence";
import { excerptAround } from "./places";
import {
  answerSchema,
  AUDIT_PROMPT,
  auditSchema,
  PLACE_PROMPT,
  PLAN_PROMPT,
  planSchema,
  WALKTHROUGH_VERSION,
  WRITE_PROMPT,
} from "./prompts";
import { NoWalkthrough, type WalkthroughSource } from "./source";

// One model writes, two others check, all paid from the Sarvam credit. In
// rupees for a million tokens (docs.sarvam.ai, and what the bills say).
const MODELS = {
  writer: {
    id: "deepseekv4.1-flash-1214",
    input: 14,
    cached: 0.25,
    output: 55,
  },
  // Neither is of the writer's family, nor of the other's.
  auditor: { id: "glm5.3-flash", input: 13.5, cached: 2.5, output: 45 },
  second: { id: "gemma4", input: 35, cached: 10, output: 90 },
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

/** A text by its letters and digits: models mend spaces and quotes. */
const lettersOf = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");
/** Whether each line it quotes is there: they need not be neighbours. */
const isQuoted = (quote: string, known: string) => {
  const lines = quote
    .split(/\n|\[\.\.\.\]|\s\.\.\.\s|\.\.\.$|…/)
    .map(lettersOf)
    .filter((line) => line.length >= 6);
  return lines.length > 0 && lines.every((line) => known.includes(line));
};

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
  const { draft, opening, dropped } = checkAnswer(answer, shown);
  const little = tooLittle(draft);
  if (little) throw new Error(`Too little can be backed: ${little}.`);

  // Two other models each read what the claims cite, whole, and strike out.
  // Nothing is reworded: a claim is right as it was written, or it goes.
  const shownPaths = files.map(({ path }) => path);
  const audit = async (
    role: "auditor" | "second",
    system: string,
    claims: readonly WalkthroughClaim[],
    isFlow: boolean,
  ): Promise<WalkthroughClaim[]> => {
    if (!claims.length) return [];
    const evidence = evidenceFor(claims, source.texts, shownPaths);
    const { verdicts } = await ask({
      role,
      system,
      user: toTaggedMessage({
        code: evidence,
        claims: claims
          .map(
            ({ title, text, at }, index) =>
              `${index + 1}. ${isFlow ? "(step) " : ""}${title}: ${text} [${at.map(({ path, name }) => `${path} ${name}`).join(", ")}]`,
          )
          .join("\n"),
      }),
      schema: auditSchema,
      effort: "high",
      maxTokens: 24_000,
    });
    const known = lettersOf(evidence);
    return claims.filter((claim, index) => {
      const found = verdicts.find(({ number }) => number === index + 1);
      const problem = !found
        ? "not judged"
        : !found.holds
          ? found.against
          : isQuoted(found.quote, known)
            ? null
            : `quotes what is not there: ${found.quote}`;
      if (problem)
        dropped.push(`${role}: ${claim.title}: ${claim.text} (${problem})`);
      return !problem;
    });
  };
  const audited = async (
    claims: readonly WalkthroughClaim[],
    isFlow = false,
  ) => {
    const exact = await audit("auditor", AUDIT_PROMPT, claims, isFlow);
    const agreed = await audit("second", AUDIT_PROMPT, exact, isFlow);
    // Last, whether each link is the place to go to.
    return audit("auditor", PLACE_PROMPT, agreed, isFlow);
  };
  const [openingLeft, flow, parts, start] = await Promise.all([
    audited(opening),
    audited(draft.flow, true),
    audited(draft.parts),
    audited(draft.start),
  ]);
  const final = withoutStrays({
    opening: openingLeft
      .slice(0, 3)
      .map(({ text }) => text)
      .join(" "),
    flowTitle: draft.flowTitle,
    flow,
    parts,
    start,
  });
  const left = tooLittle(final);
  if (left)
    throw new Error(
      `Too little is left after the check: ${left}. ${dropped.slice(0, 3).join(" | ")}`,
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
  };
}
