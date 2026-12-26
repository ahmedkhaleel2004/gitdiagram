import "server-only";

import { readControls } from "~/server/admin/controls";
import { readIntEnv } from "~/server/env";
import { errorText, logEvent } from "~/server/log";
import type { Effort, Planner } from "./director";

// One model writes the script and designs every scene. Its first call
// caches the shared repository context for all the parallel designers.
const STANDARD = "claude-sonnet-5-6";
const PREMIUM = "claude-opus-5-6";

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

function filmPlanner(model: typeof STANDARD | typeof PREMIUM): Planner {
  const planner = {
    model,
    effort: readEffort(
      model === STANDARD ? "VIDEO_STANDARD_EFFORT" : "VIDEO_PLANNER_EFFORT",
      "medium",
    ),
  };
  // Only an explicitly named, funded alternate provider may stand in.
  // Old role-specific worker settings cannot change either tier.
  const fallback = process.env.VIDEO_FALLBACK_MODEL?.trim();
  if (!fallback || !isOpenAIModel(fallback) || !hasKeyFor(fallback))
    return planner;
  return {
    ...planner,
    fallback: {
      model: fallback,
      effort: readEffort("VIDEO_FALLBACK_EFFORT", "medium"),
    },
  };
}

export function premiumPlanner(): Planner {
  return filmPlanner(PREMIUM);
}

function standardPlanner(): Planner {
  return filmPlanner(STANDARD);
}

/**
 * Claude Opus 5.6 at high effort writes and designs the whole film, with no
 * stand-in: a failure fails the run. Only the operator may ask for it, one
 * video at a time (the generate route's `allOpus`).
 */
const ALL_OPUS_PLANNER: Planner = {
  model: PREMIUM,
  effort: "high",
};

/** Every model a video may be made with, for checking their keys. */
export function plannerModels(): string[] {
  return [STANDARD, PREMIUM];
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
  /** No personal premium allowance for a visitor from a limited country. */
  limited?: boolean;
  takePremium: () => Promise<{ refund: () => Promise<void> } | null>;
  /** Someone paid for this video. */
  bought?: boolean;
  /** The operator asked for Opus at high effort in every role. */
  allOpus?: boolean;
}): Promise<PlannerChoice> {
  if (params.operator && params.allOpus) return { planner: ALL_OPUS_PLANNER };
  if (params.operator) return { planner: premiumPlanner() };
  if (params.bought) return { planner: premiumPlanner() };
  if (params.stars >= readIntEnv("VIDEO_PREMIUM_MIN_STARS", 10_000))
    return { planner: premiumPlanner() };
  if (params.priority && !params.limited) {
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
