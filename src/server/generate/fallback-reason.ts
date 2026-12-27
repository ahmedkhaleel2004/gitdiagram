import {
  IncompleteAnswerError,
  SilentModelError,
  isOpenAiOutOfCredit,
  UnusableGraphError,
  UpstreamProviderError,
} from "~/server/generate/errors";
import type { AIProvider } from "~/server/generate/model-config";

type FallbackReason =
  | "stalled"
  | "slow"
  | "out_of_credit"
  | "rate_limited"
  | "provider_error"
  | "cut_off"
  | "unusable_graph"
  | "invalid_answer";

/** Why a backup model drew the diagram, for the logs. */
export interface GenerationFallback {
  from: AIProvider;
  reason: FallbackReason;
  /** The first provider's HTTP status, when it refused the request. */
  status?: number;
}

/**
 * Names what went wrong with the first provider. Only a word and a status:
 * an error's own text can quote the answer, and with it a private repository.
 */
export function describeFallback(params: {
  from: AIProvider;
  timedOut: boolean;
  error: unknown;
}): GenerationFallback {
  const { from, error } = params;
  if (params.timedOut) return { from, reason: "slow" };
  if (error instanceof UnusableGraphError)
    return { from, reason: "unusable_graph" };
  if (!(error instanceof UpstreamProviderError))
    return { from, reason: "invalid_answer" };
  if (error.cause instanceof SilentModelError)
    return { from, reason: "stalled" };
  if (error.cause instanceof IncompleteAnswerError)
    return { from, reason: "cut_off" };
  const status = (error.cause as { status?: unknown } | undefined)?.status;
  return {
    from,
    reason:
      status === 402 || isOpenAiOutOfCredit(error)
        ? "out_of_credit"
        : status === 429
          ? "rate_limited"
          : "provider_error",
    ...(typeof status === "number" ? { status } : {}),
  };
}
