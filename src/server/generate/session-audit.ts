import type {
  GenerationCostSummary,
  GenerationStageUsage,
} from "~/features/diagram/cost";
import type {
  DiagramGraph,
  GenerationSessionAudit,
  GraphAttemptAudit,
} from "~/features/diagram/graph";
import { redactUpstreamProviderTextForSharedRecord } from "~/server/generate/errors";

function nowIso(): string {
  return new Date().toISOString();
}

export function createGenerationSessionAudit(params: {
  sessionId: string;
  provider: string;
  model: string;
}): GenerationSessionAudit {
  const createdAt = nowIso();
  return {
    sessionId: params.sessionId,
    status: "running",
    stage: "started",
    provider: params.provider,
    model: params.model,
    graph: null,
    graphAttempts: [],
    stageUsages: [],
    createdAt,
    updatedAt: createdAt,
  };
}

export function toStoredSessionSummary(
  audit: GenerationSessionAudit,
): GenerationSessionAudit {
  return {
    sessionId: audit.sessionId,
    status: audit.status,
    stage: audit.stage,
    provider: audit.provider,
    model: audit.model,
    analysisModel: audit.analysisModel,
    sourcePaths: audit.sourcePaths,
    unavailableSourceCount: audit.unavailableSourceCount,
    quotaStatus: audit.quotaStatus,
    quotaBucket: audit.quotaBucket,
    quotaDateUtc: audit.quotaDateUtc,
    actualCommittedTokens: audit.actualCommittedTokens,
    quotaResetAt: audit.quotaResetAt,
    estimatedCost: audit.estimatedCost,
    finalCost: audit.finalCost,
    // Successful artifacts already carry the canonical graph at the top level.
    // Keep failed-session context, but avoid serializing the same successful
    // graph twice. Older version-1 artifacts with both copies remain readable.
    graph: audit.status === "failed" ? audit.graph : null,
    graphAttempts: audit.status === "failed" ? audit.graphAttempts : [],
    // Keep compact billing evidence for mixed-model runs across reloads.
    stageUsages: (audit.stageUsages ?? []).filter(
      (stage) => stage.stage !== "estimate",
    ),
    // The live SSE audit may show a caller their own provider's raw error, but
    // this summary is written to shared storage (the public failure record and
    // the artifact's latest session summary) and served to later visitors, so
    // raw upstream provider text must never survive into it.
    validationError: redactUpstreamProviderTextForSharedRecord(
      audit.validationError,
    ),
    failureStage: audit.failureStage,
    compilerError: audit.compilerError,
    renderError: audit.renderError,
    createdAt: audit.createdAt,
    updatedAt: audit.updatedAt,
  };
}

/**
 * Projects the internal audit onto the small, diagnostic summary that is safe
 * to repeat in a terminal SSE event. The terminal event already carries the
 * successful explanation, graph, and Mermaid source at the top level, so
 * embedding them (and the successful graph attempt) in the audit multiplies
 * the response size without giving the client any new information.
 *
 * Failed graph attempts remain useful when generation does not complete. Keep
 * their raw model output and validation feedback, but drop the parsed graph
 * because it is a second representation of the same output.
 */
export function toTerminalSessionAudit(
  audit: GenerationSessionAudit,
): GenerationSessionAudit {
  const failedGraphAttempts: GenerationSessionAudit["graphAttempts"] = [];
  if (audit.status === "failed") {
    for (const attempt of audit.graphAttempts) {
      if (attempt.status === "failed") {
        failedGraphAttempts.push({ ...attempt, graph: null });
      }
    }
  }

  return {
    ...toStoredSessionSummary(audit),
    graphAttempts: failedGraphAttempts,
    stageUsages: [],
    // Raw here: a caller may read their own provider's error.
    validationError: audit.validationError,
  };
}

export function withStage(
  audit: GenerationSessionAudit,
  stage: string,
): GenerationSessionAudit {
  return {
    ...audit,
    stage,
    updatedAt: nowIso(),
  };
}

export function withEstimatedCost(
  audit: GenerationSessionAudit,
  estimatedCost: GenerationCostSummary,
): GenerationSessionAudit {
  return {
    ...audit,
    estimatedCost,
    updatedAt: nowIso(),
  };
}

export function withFinalCost(
  audit: GenerationSessionAudit,
  finalCost: GenerationCostSummary,
): GenerationSessionAudit {
  return {
    ...audit,
    finalCost,
    updatedAt: nowIso(),
  };
}

export function withStageUsage(
  audit: GenerationSessionAudit,
  stageUsage: GenerationStageUsage,
): GenerationSessionAudit {
  return {
    ...audit,
    stageUsages: [...audit.stageUsages, stageUsage],
    updatedAt: nowIso(),
  };
}

export function withGraphAttempt(
  audit: GenerationSessionAudit,
  attempt: GraphAttemptAudit,
): GenerationSessionAudit {
  return {
    ...audit,
    graphAttempts: [...audit.graphAttempts, attempt],
    updatedAt: nowIso(),
  };
}

export function withGraph(
  audit: GenerationSessionAudit,
  graph: DiagramGraph,
): GenerationSessionAudit {
  return {
    ...audit,
    graph,
    updatedAt: nowIso(),
  };
}

export function withFailure(
  audit: GenerationSessionAudit,
  params: {
    failureStage: string;
    validationError?: string;
  },
): GenerationSessionAudit {
  return {
    ...audit,
    status: "failed",
    failureStage: params.failureStage,
    validationError: params.validationError,
    updatedAt: nowIso(),
  };
}

export function withSuccess(
  audit: GenerationSessionAudit,
): GenerationSessionAudit {
  return {
    ...audit,
    status: "succeeded",
    updatedAt: nowIso(),
  };
}
