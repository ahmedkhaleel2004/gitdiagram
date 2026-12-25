import type { GenerationSessionAudit } from "~/features/diagram/graph";
import {
  finalizeComplimentaryQuota,
  type ComplimentaryQuotaReservation,
} from "~/server/generate/complimentary-gate";
import type { GenerationFallback } from "~/server/generate/fallback-reason";
import type { GenerationUsageAccounting } from "~/server/generate/graph-planner";
import type { GraphValidationCategory } from "~/server/generate/graph";
import { sumGenerationUsage } from "~/server/generate/pricing";
import { refundGenerationRateLimit } from "~/server/generate/rate-limit";
import type { GenerationStreamState } from "~/server/generate/sse-writer";
import {
  persistGenerationResult,
  type SuccessfulDiagramState,
} from "~/server/storage/generation-persistence";
import type { ArtifactVisibility } from "~/server/storage/types";

/**
 * What came of drawing a public diagram on OpenAI's free tokens before Sarvam:
 * "used", or why Sarvam went first. Null when the run was never eligible.
 */
export type FreeTokensFirst = "used" | "used_up" | "unreachable" | null;

type PostResponseTask = () => Promise<void>;

export interface FinalizeGenerationStreamParams {
  abortCause: "client" | "deadline" | null;
  accounting: GenerationUsageAccounting;
  apiKey?: string;
  audit: GenerationSessionAudit;
  /** Where a private result is stored (see RequestCredentials.githubStorageKey). */
  githubStorageKey?: string;
  postResponseTasks: PostResponseTask[];
  quotaReservation: ComplimentaryQuotaReservation | null;
  rateLimitedClientIp: string | null;
  rateLimitedWindowStartSeconds: number;
  recordTiming: (stage: string, startedAt: number) => void;
  repo: string;
  repositoryVerified: boolean;
  sendTerminal: (
    audit: GenerationSessionAudit,
    persistenceWarning?: string,
  ) => Promise<boolean>;
  storageVisibility: ArtifactVisibility;
  streamState: GenerationStreamState;
  successfulDiagramState: SuccessfulDiagramState | null;
  username: string;
}

/** Turns a run's reservation into what Luna used. Never throws: a reservation
 * that cannot be settled is charged whole when its lease runs out. */
export async function settleFreeTokens(params: {
  accounting: GenerationUsageAccounting;
  audit: GenerationSessionAudit;
  recordTiming: (stage: string, startedAt: number) => void;
  reservation: ComplimentaryQuotaReservation;
  wasCancelled: boolean;
}): Promise<GenerationSessionAudit> {
  const quotaFinalizationStartedAt = performance.now();
  const measuredCommittedTokens = sumGenerationUsage(
    ...params.accounting.actualUsages,
  ).totalTokens;
  // Output can exceed the reservation estimate. Even when another stage is
  // interrupted, never clamp measured usage back down to that reservation.
  const actualCommittedTokens =
    params.accounting.hasCompleteMeasuredUsage &&
    params.accounting.completedUnmeasuredTokenEstimate === 0 &&
    !params.wasCancelled
      ? measuredCommittedTokens
      : Math.max(
          measuredCommittedTokens,
          Math.min(
            params.reservation.reservedTokens,
            measuredCommittedTokens +
              params.accounting.completedUnmeasuredTokenEstimate +
              params.accounting.pendingModelRequestTokenEstimate,
          ),
        );

  try {
    await finalizeComplimentaryQuota({
      reservation: params.reservation,
      committedTokens: actualCommittedTokens,
    });
    return {
      ...params.audit,
      quotaStatus: "finalized",
      quotaBucket: params.reservation.quotaBucket,
      quotaDateUtc: params.reservation.quotaDateUtc,
      actualCommittedTokens,
      quotaResetAt: params.reservation.quotaResetAt,
    };
  } catch (quotaError) {
    console.error(
      JSON.stringify({
        event: "generate.quota.finalization_failed",
        session_id: params.audit.sessionId,
        error:
          quotaError instanceof Error ? quotaError.message : "Unknown error",
      }),
    );
  } finally {
    params.recordTiming("quota_finalization", quotaFinalizationStartedAt);
  }
  return params.audit;
}

export async function finalizeGenerationStream(
  params: FinalizeGenerationStreamParams,
): Promise<GenerationSessionAudit> {
  let audit = params.audit;
  let terminalSent = false;
  let persistenceWarning: string | undefined;

  if (params.abortCause === "deadline") {
    terminalSent = await params.sendTerminal(audit);
  }

  if (params.quotaReservation) {
    audit = await settleFreeTokens({
      accounting: params.accounting,
      audit,
      recordTiming: params.recordTiming,
      reservation: params.quotaReservation,
      wasCancelled: params.streamState.wasCancelled,
    });
  }

  if (params.repositoryVerified) {
    persistenceWarning = await persistGenerationResult({
      username: params.username,
      repo: params.repo,
      githubPat: params.githubStorageKey,
      visibility: params.storageVisibility,
      audit,
      successfulDiagramState: params.successfulDiagramState,
      usedOwnKey: Boolean(params.apiKey),
      postResponseTasks: params.postResponseTasks,
      recordTiming: params.recordTiming,
    });
  } else if (params.rateLimitedClientIp) {
    params.postResponseTasks.push(() =>
      refundGenerationRateLimit({
        clientIp: params.rateLimitedClientIp,
        windowStartSeconds: params.rateLimitedWindowStartSeconds,
      }),
    );
  }

  if (!terminalSent) {
    await params.sendTerminal(audit, persistenceWarning);
  }

  return audit;
}

export function logGenerationFinished(params: {
  accounting: GenerationUsageAccounting;
  audit: GenerationSessionAudit;
  /** Set when a backup model took over from the first one. */
  fallback: GenerationFallback | null;
  freeTokens: FreeTokensFirst;
  /** Set when an early read said "used_up", so no hold was asked for. */
  freeTokensHoldSkipped: boolean;
  graphValidationCategoryCounts: Partial<
    Record<GraphValidationCategory, number>
  >;
  invocationStartedAt: number;
  stageTimingsMs: Record<string, number>;
  storageVisibility: ArtifactVisibility;
  streamState: GenerationStreamState;
  terminalErrorCode: string | null;
}) {
  const totalUsage = sumGenerationUsage(
    ...params.accounting.replacedUsages,
    ...params.accounting.actualUsages,
  );
  const analysisModel = params.audit.analysisModel ?? params.audit.model;
  console.info(
    JSON.stringify({
      event: "generate.stream.finished",
      session_id: params.audit.sessionId,
      outcome: params.streamState.wasCancelled
        ? "cancelled"
        : params.audit.status === "succeeded"
          ? "succeeded"
          : "failed",
      error_code: params.terminalErrorCode,
      stage: params.audit.failureStage ?? params.audit.stage,
      elapsed_ms: Math.round(performance.now() - params.invocationStartedAt),
      stage_timings_ms: params.stageTimingsMs,
      provider: params.audit.provider,
      model: params.audit.model,
      analysis_model: analysisModel,
      fallback_from: params.fallback?.from ?? null,
      fallback_reason: params.fallback?.reason ?? null,
      fallback_status: params.fallback?.status ?? null,
      free_tokens_first: params.freeTokens,
      free_tokens_hold_skipped: params.freeTokensHoldSkipped,
      source_file_count: params.audit.sourcePaths?.length ?? 0,
      unavailable_source_count: params.audit.unavailableSourceCount ?? 0,
      cost_usd: params.audit.finalCost?.amountUsd,
      cost_is_estimate: params.audit.finalCost?.kind === "estimate",
      slow_request_retries: params.audit.stageUsages.filter(
        (stage) =>
          stage.stage === "explanation" &&
          stage.model === analysisModel &&
          stage.costSummary.kind === "estimate",
      ).length,
      visibility: params.storageVisibility,
      input_tokens: totalUsage.inputTokens,
      output_tokens: totalUsage.outputTokens,
      total_tokens: totalUsage.totalTokens,
      cache_write_tokens: totalUsage.cacheWriteTokens ?? 0,
      cached_input_tokens: totalUsage.cachedInputTokens ?? 0,
      reasoning_tokens: totalUsage.reasoningTokens ?? 0,
      graph_validation_categories: params.graphValidationCategoryCounts,
      quota_committed_tokens: params.audit.actualCommittedTokens ?? null,
    }),
  );
}
