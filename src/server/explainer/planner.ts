import "server-only";

import { readControls } from "~/server/admin/controls";
import { readIntEnv } from "~/server/env";
import { errorText, logEvent } from "~/server/log";
import type { Effort, Planner } from "./director";

// Which model makes a video. The script decides how good a film is, so the best
// writer makes the ones that matter most: Claude Opus 5.6 for
// - the operator's videos,
// - popular repositories, whoever asks (VIDEO_PREMIUM_MIN_STARS),
// - bought videos,
// - a priority visitor's first of the day, if VIDEO_PREMIUM_PERSON_DAILY_LIMIT
//   is set (takePremiumVideo).
// Claude Sonnet 5.6 writes the rest: better than Opus 5.5, which wrote every
// film before, and cheap enough for the monthly Claude credit to last (both at
// medium effort, see experiments/video-opus-5-6). Claude Haiku 5.5 designs the
// scenes of all of them: blind-judged level with GPT-6.1 Sol at under a third
// of the price (see experiments/video-haiku-designer), unless
// VIDEO_PREMIUM_OPUS_DESIGNS=1 has Opus design its own. A visitor let in from
// a limited country (features/admin/limited-countries.ts) always gets the
// standard planner, even for a popular repository.
//
// If one writer fails, the other writes the script. Nothing stands behind
// Claude itself: OpenAI's balance pays for the free diagrams,
// never for films, so without Claude credit new videos pause
// (claude-credit-pause.ts). VIDEO_FALLBACK_MODEL names a stand-in when there
// is one to pay for.

/** GPT models run on OpenAI; every other model on the Claude API. */
export const isOpenAIModel = (model: string) => /^gpt-/i.test(model);

/** Whether the API key the model's provider needs is set. */
export function hasKeyFor(model: string): boolean {
  const key = isOpenAIModel(model)
    ? process.env.OPENAI_API_KEY
    : process.env.ANTHROPIC_API_KEY;
  return Boolean(key?.trim());
}

function readEffort(name: string, fallback: Effort): Effort {
  const value = process.env[name]?.trim();
  return value === "low" || value === "medium" || value === "high"
    ? value
    : fallback;
}

/** The films' scene designer. */
function standardDesigner() {
  return {
    model: process.env.VIDEO_STANDARD_MODEL?.trim() || "claude-haiku-5-5",
    effort: readEffort("VIDEO_STANDARD_EFFORT", "medium"),
  };
}

/**
 * VIDEO_FALLBACK_MODEL, when it is set (it is not by default), `model` is on
 * the other provider and the stand-in's key is set: what fails one Claude model (no credit, an outage)
 * usually fails the others too.
 */
function otherProvider(model: string) {
  const standIn = process.env.VIDEO_FALLBACK_MODEL?.trim();
  if (!standIn) return undefined;
  const fallback = {
    model: standIn,
    effort: readEffort("VIDEO_FALLBACK_EFFORT", "medium"),
  };
  return isOpenAIModel(fallback.model) !== isOpenAIModel(model) &&
    hasKeyFor(fallback.model)
    ? fallback
    : undefined;
}

const premiumWriter = () =>
  process.env.VIDEO_PLANNER_MODEL?.trim() || "claude-opus-5-6";
const standardWriter = () =>
  process.env.VIDEO_STANDARD_DIRECTOR_MODEL?.trim() || "claude-sonnet-5-6";

/**
 * Who writes the script when the director fails: the other provider's model if
 * one is named, else the other Claude writer (a far better one than the
 * designer, which would step in otherwise).
 */
function withStandIn(planner: Planner, otherWriter: string): Planner {
  const { designer } = planner;
  if (
    !designer ||
    isOpenAIModel(designer.model) !== isOpenAIModel(planner.model)
  )
    return planner;
  const fallback =
    otherProvider(planner.model) ??
    (otherWriter !== planner.model &&
    isOpenAIModel(otherWriter) === isOpenAIModel(planner.model)
      ? { model: otherWriter, effort: planner.effort }
      : undefined);
  return fallback ? { ...planner, fallback } : planner;
}

/**
 * Claude Opus writes the script and the standard designer designs the scenes.
 * With VIDEO_PREMIUM_OPUS_DESIGNS=1, Opus designs too; when it then fails for
 * any reason but a refusal, a model named on the other provider takes over
 * both roles if its key is set.
 */
export function premiumPlanner(): Planner {
  const model = premiumWriter();
  const effort = readEffort("VIDEO_PLANNER_EFFORT", "medium");
  const designer = standardDesigner();
  if (designer.model === model) return { model, effort };
  if (process.env.VIDEO_PREMIUM_OPUS_DESIGNS?.trim() !== "1")
    return withStandIn({ model, effort, designer }, standardWriter());
  const fallback =
    isOpenAIModel(designer.model) !== isOpenAIModel(model) &&
    hasKeyFor(designer.model)
      ? designer
      : otherProvider(model);
  return { model, effort, ...(fallback ? { fallback } : {}) };
}

/**
 * Claude Sonnet writes the script (one call, where the story is made) and the
 * standard designer designs the scenes. VIDEO_STANDARD_DIRECTOR_MODEL set to
 * the standard model makes that model do both.
 */
function standardPlanner(): Planner {
  const designer = standardDesigner();
  const director = standardWriter();
  if (director === designer.model) return designer;
  return withStandIn(
    {
      model: director,
      effort: readEffort("VIDEO_PLANNER_EFFORT", "medium"),
      designer,
    },
    premiumWriter(),
  );
}

/**
 * Claude Opus 5.6 at high effort writes and designs the whole film, with no
 * stand-in: a failure fails the run. Only the operator may ask for it, one
 * video at a time (the generate route's `allOpus`).
 */
const ALL_OPUS_PLANNER: Planner = {
  model: "claude-opus-5-6",
  effort: "high",
};

/** Every model a video may be made with, for checking their keys. */
export function plannerModels(): string[] {
  return [premiumPlanner(), standardPlanner()].flatMap((planner) => [
    planner.model,
    ...(planner.designer ? [planner.designer.model] : []),
  ]);
}

export interface PlannerChoice {
  planner: Planner;
  /** Gives back the visitor's premium video if the run fails for free. */
  refund?: () => Promise<void>;
}

/**
 * Without OpenAI's stand-in while its credit is nearly gone (the dashboard's
 * "Free diagrams only" switch, which a watch on the balance turns on): one
 * day of the Claude API failing would spend what keeps the free diagrams
 * going. A film Claude cannot make then fails, and is refunded.
 */
async function keepOpenAICredit(choice: PlannerChoice): Promise<PlannerChoice> {
  const { fallback, ...planner } = choice.planner;
  if (!fallback || !isOpenAIModel(fallback.model)) return choice;
  return (await readControls()).freeDiagramsOnly
    ? { ...choice, planner }
    : choice;
}

export async function choosePlanner(
  params: Parameters<typeof pickPlanner>[0],
): Promise<PlannerChoice> {
  return keepOpenAICredit(await pickPlanner(params));
}

async function pickPlanner(params: {
  operator: boolean;
  stars: number;
  priority: boolean;
  /** Never the premium planner (a visitor from a limited country). */
  standardOnly?: boolean;
  takePremium: () => Promise<{ refund: () => Promise<void> } | null>;
  /** Someone paid for this video. */
  bought?: boolean;
  /** The operator asked for Opus at high effort in every role. */
  allOpus?: boolean;
}): Promise<PlannerChoice> {
  if (params.operator && params.allOpus) return { planner: ALL_OPUS_PLANNER };
  if (params.operator) return { planner: premiumPlanner() };
  if (params.bought) return { planner: premiumPlanner() };
  if (params.standardOnly) return { planner: standardPlanner() };
  if (params.stars >= readIntEnv("VIDEO_PREMIUM_MIN_STARS", 10_000))
    return { planner: premiumPlanner() };
  if (params.priority) {
    // Without Redis the visitor gets the standard model, never a free premium one.
    const taken = await params.takePremium().catch((error: unknown) => {
      logEvent("error", "video.premium.take_failed", {
        error: errorText(error),
      });
      return null;
    });
    if (taken) return { planner: premiumPlanner(), refund: taken.refund };
  }
  return { planner: standardPlanner() };
}
