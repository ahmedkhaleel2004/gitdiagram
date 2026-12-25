import { randomUUID } from "node:crypto";

import { readControls } from "~/server/admin/controls";
import { MAX_GRAPH_ATTEMPTS } from "~/features/diagram/graph";
import {
  buildQuotaKey,
  commitQuotaUsageInUpstash,
  reserveQuotaInUpstash,
} from "~/server/storage/quota-store";
import { upstashCommand } from "~/server/storage/upstash";
import { readIntEnv } from "~/server/env";
import { LUNA_MODEL, type AIProvider } from "~/server/generate/model-config";
import {
  EXPLANATION_ESTIMATED_OUTPUT_TOKENS,
  GRAPH_ESTIMATED_OUTPUT_TOKENS,
  GRAPH_RETRY_INPUT_BUFFER_TOKENS,
} from "~/server/generate/generation-policy";

const DEFAULT_DAILY_LIMIT_TOKENS = 10_000_000;
const DEFAULT_MODEL_FAMILY = "gpt-6-luna";
// Public diagrams stop going to Luna first at this share of the daily limit.
// OpenAI bills by its own count, which also has what this one cannot see: tests
// on the same key (320,000 tokens on 2026-12-21) and runs that cross midnight
// UTC. What is left serves Luna as the backup.
const FREE_FIRST_SHARE = 0.95;
const COMPLIMENTARY_QUOTA_BUCKET = "openai-complimentary-small-models";
const QUOTA_FINALIZATION_ATTEMPTS = 2;
const DEFAULT_DENIAL_MESSAGE =
  "GitDiagram's free daily OpenAI capacity is used up for now. I'm a solo student engineer running this free and open source, so please try again after 00:00 UTC or use your own OpenAI API key.";
const DEFAULT_PROVIDER_MISMATCH_MESSAGE =
  "GitDiagram's complimentary-only mode requires AI_PROVIDER=openai on the default server key. I'm a solo student engineer running this free and open source, so please switch the server back to OpenAI or use your own API key.";
const DEFAULT_MODEL_MISMATCH_MESSAGE =
  "GitDiagram's complimentary-only mode requires the configured complimentary model family on the default server key. Please use your own API key or try again later.";

export interface ComplimentaryQuotaReservation {
  reservationId: string;
  quotaBucket: string;
  quotaDateUtc: string;
  quotaResetAt: string;
  reservedTokens: number;
}

export interface ComplimentaryAdmissionEstimate {
  explanationInputTokens: number;
  graphStaticInputTokens: number;
  graphRepairStaticInputTokens: number;
}

/** The tokens settled so far on one UTC day, as an early read found them. */
export interface SettledFreeTokens {
  quotaDateUtc: string;
  tokens: number;
}

export type ComplimentaryGenerationStage =
  { stage: "explanation" } | { stage: "graph"; attempt: number };

function readEnvFlag(name: string): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function readEnvString(name: string, fallback: string): string {
  return process.env[name]?.trim().toLowerCase() || fallback;
}

function normalizeModelFamily(model: string): string {
  const normalized = model.trim().toLowerCase();
  const withoutProvider = normalized.includes("/")
    ? (normalized.split("/").at(-1) ?? normalized)
    : normalized;
  return withoutProvider.replace(/-\d{4}-\d{2}-\d{2}$/i, "");
}

export function isComplimentaryGateEnabled(): boolean {
  return readEnvFlag("OPENAI_COMPLIMENTARY_GATE_ENABLED");
}

/**
 * Whether new diagrams may use only OpenAI's free daily tokens right now: the
 * deployment says so, or the live freeDiagramsOnly switch is on. A run reads
 * this once and keeps the answer, so a flip never splits its accounting.
 */
export async function readComplimentaryMode(): Promise<boolean> {
  return (
    isComplimentaryGateEnabled() || (await readControls()).freeDiagramsOnly
  );
}

export function getComplimentaryDailyLimitTokens(): number {
  return readIntEnv(
    "OPENAI_COMPLIMENTARY_DAILY_LIMIT_TOKENS",
    DEFAULT_DAILY_LIMIT_TOKENS,
    { min: 1 },
  );
}

/** Where public diagrams stop going to Luna first for the day. */
export function getFreeFirstLimitTokens(): number {
  return Math.floor(getComplimentaryDailyLimitTokens() * FREE_FIRST_SHARE);
}

/**
 * Whether a diagram bound for Sarvam may be drawn by Luna first, on OpenAI's
 * free daily tokens. Never a private repository: OpenAI may train on what the
 * free tokens pay for.
 */
export function mayUseFreeTokensFirst(params: {
  provider: AIProvider;
  isPrivate: boolean;
}): boolean {
  return (
    params.provider === "sarvam" &&
    !params.isPrivate &&
    Boolean(process.env.OPENAI_API_KEY?.trim()) &&
    modelMatchesComplimentaryFamily(LUNA_MODEL)
  );
}

function getComplimentaryModelFamily(): string {
  return normalizeModelFamily(
    readEnvString("OPENAI_COMPLIMENTARY_MODEL_FAMILY", DEFAULT_MODEL_FAMILY),
  );
}

function getComplimentaryQuotaDateUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function getComplimentaryQuotaResetAt(now = new Date()): string {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  ).toISOString();
}

export function shouldApplyComplimentaryGate(params: {
  enabled: boolean;
  provider: AIProvider;
  apiKey?: string;
}): boolean {
  if (!params.enabled) {
    return false;
  }

  if (params.provider !== "openai") {
    return false;
  }

  return !params.apiKey;
}

export function modelMatchesComplimentaryFamily(model: string): boolean {
  return normalizeModelFamily(model) === getComplimentaryModelFamily();
}

export function getComplimentaryQuotaBucket(): string {
  return COMPLIMENTARY_QUOTA_BUCKET;
}

export function buildComplimentaryAdmissionTokens(
  estimate: ComplimentaryAdmissionEstimate,
): number {
  const explanationStageTokens = buildComplimentaryStageTokenEstimate(
    estimate,
    {
      stage: "explanation",
    },
  );
  const firstGraphAttemptTokens = buildComplimentaryStageTokenEstimate(
    estimate,
    {
      stage: "graph",
      attempt: 1,
    },
  );
  const retryGraphAttemptTokens = buildComplimentaryStageTokenEstimate(
    estimate,
    {
      stage: "graph",
      attempt: 2,
    },
  );

  return (
    explanationStageTokens +
    firstGraphAttemptTokens +
    retryGraphAttemptTokens * Math.max(MAX_GRAPH_ATTEMPTS - 1, 0)
  );
}

/**
 * Estimates usage for the provider request currently in flight when measured
 * usage is unavailable. This is not an output cap or a guaranteed upper bound.
 * Interrupted generations do not charge for graph retries that never ran.
 */
export function buildComplimentaryStageTokenEstimate(
  estimate: ComplimentaryAdmissionEstimate,
  stage: ComplimentaryGenerationStage,
): number {
  if (stage.stage === "explanation") {
    return (
      estimate.explanationInputTokens + EXPLANATION_ESTIMATED_OUTPUT_TOKENS
    );
  }

  if (stage.attempt <= 1) {
    return (
      estimate.graphStaticInputTokens +
      EXPLANATION_ESTIMATED_OUTPUT_TOKENS +
      GRAPH_ESTIMATED_OUTPUT_TOKENS
    );
  }

  return (
    estimate.graphRepairStaticInputTokens +
    EXPLANATION_ESTIMATED_OUTPUT_TOKENS +
    GRAPH_ESTIMATED_OUTPUT_TOKENS +
    GRAPH_RETRY_INPUT_BUFFER_TOKENS +
    GRAPH_ESTIMATED_OUTPUT_TOKENS
  );
}

/** Today's complimentary tokens: measured use, in-flight reservations, limit. */
export async function readComplimentaryUsageToday(): Promise<{
  enabled: boolean;
  usedTokens: number;
  reservedTokens: number;
  limitTokens: number;
}> {
  const [used, reserved] = await upstashCommand<Array<string | null>>([
    "HMGET",
    buildQuotaKey(
      getComplimentaryQuotaDateUtc(),
      getComplimentaryQuotaBucket(),
    ),
    "used_tokens",
    "reserved_tokens",
  ]);
  return {
    enabled: await readComplimentaryMode(),
    usedTokens: Number(used) || 0,
    reservedTokens: Number(reserved) || 0,
    limitTokens: getComplimentaryDailyLimitTokens(),
  };
}

/**
 * Today's settled tokens, without the ones still held: those come back when a
 * run uses less than it held, so they cannot say that a later hold is refused.
 * Writes nothing. Undefined when the store's answer is not a plain count.
 */
export async function readSettledFreeTokens(): Promise<
  SettledFreeTokens | undefined
> {
  const quotaDateUtc = getComplimentaryQuotaDateUtc();
  const used = await upstashCommand<unknown>([
    "HGET",
    buildQuotaKey(quotaDateUtc, getComplimentaryQuotaBucket()),
    "used_tokens",
  ]);
  return typeof used === "string" && /^\d{1,15}$/.test(used)
    ? { quotaDateUtc, tokens: Number(used) }
    : undefined;
}

export function getComplimentaryDenialMessage(): string {
  return DEFAULT_DENIAL_MESSAGE;
}

export function getComplimentaryProviderMismatchMessage(): string {
  return DEFAULT_PROVIDER_MISMATCH_MESSAGE;
}

export function getComplimentaryModelMismatchMessage(): string {
  return DEFAULT_MODEL_MISMATCH_MESSAGE;
}
/** Holds tokens for a run and marks them started, before the model is asked. */
export async function admitComplimentaryQuota(params: {
  model: string;
  requestedTokens: number;
  /** Defaults to the daily limit. Infinity counts the run without limiting it. */
  tokenLimit?: number;
  /** An early read. When it already rules the hold out, no trip is made. */
  settledEarlier?: SettledFreeTokens;
  now?: Date;
}): Promise<
  | { admitted: true; reservation: ComplimentaryQuotaReservation }
  | {
      admitted: false;
      quotaResetAt: string;
      message: string;
      /** Refused on the early read alone. */
      holdSkipped?: true;
    }
> {
  const now = params.now ?? new Date();
  const quotaDateUtc = getComplimentaryQuotaDateUtc(now);
  const quotaResetAt = getComplimentaryQuotaResetAt(now);
  const quotaBucket = getComplimentaryQuotaBucket();
  const tokenLimit = Math.min(
    params.tokenLimit ?? getComplimentaryDailyLimitTokens(),
    Number.MAX_SAFE_INTEGER,
  );
  // The store refuses when settled + held + requested tokens pass the limit.
  // Within a day the settled ones only grow, so when they and this request
  // alone are past it, the answer is known. The one exception, a run settled
  // after its six-minute lease was charged whole, can only send a diagram to
  // Sarvam that Luna had room for. Another day's count says nothing.
  if (
    params.settledEarlier?.quotaDateUtc === quotaDateUtc &&
    params.settledEarlier.tokens + params.requestedTokens > tokenLimit
  ) {
    return {
      admitted: false,
      quotaResetAt,
      message: getComplimentaryDenialMessage(),
      holdSkipped: true,
    };
  }
  const reservationId = randomUUID();
  const result = await reserveQuotaInUpstash({
    quotaDateUtc,
    quotaBucket,
    tokenLimit,
    requestedTokens: params.requestedTokens,
    reservationId,
  });

  if (!result.admitted) {
    return {
      admitted: false,
      quotaResetAt,
      message: getComplimentaryDenialMessage(),
    };
  }

  return {
    admitted: true,
    reservation: {
      reservationId,
      quotaBucket,
      quotaDateUtc,
      quotaResetAt,
      reservedTokens: params.requestedTokens,
    },
  };
}

export async function finalizeComplimentaryQuota(params: {
  reservation: ComplimentaryQuotaReservation;
  committedTokens: number;
}): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= QUOTA_FINALIZATION_ATTEMPTS; attempt++) {
    try {
      await commitQuotaUsageInUpstash({
        quotaDateUtc: params.reservation.quotaDateUtc,
        quotaBucket: params.reservation.quotaBucket,
        committedTokens: params.committedTokens,
        reservationId: params.reservation.reservationId,
      });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
