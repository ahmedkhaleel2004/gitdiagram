import type {
  GenerationCostSummary,
  GenerationTokenUsage,
  GenerationStageUsage,
} from "~/features/diagram/cost";
import type { GenerationEstimateResult } from "./cost-estimate";
import {
  EXPLANATION_ESTIMATED_OUTPUT_TOKENS,
  GRAPH_ESTIMATED_OUTPUT_TOKENS,
  GRAPH_RETRY_INPUT_BUFFER_TOKENS,
} from "./generation-policy";
import { combineCostSummaries, createCostSummary } from "./pricing";

export function createFinalGenerationCostSummary(params: {
  model: string;
  estimate: GenerationEstimateResult;
  stageUsages: GenerationStageUsage[];
  hasCompleteMeasuredUsage: boolean;
  graphAttemptCount: number;
}): GenerationCostSummary {
  if (params.hasCompleteMeasuredUsage) {
    const measured = params.stageUsages
      .filter((stage) => stage.stage !== "estimate")
      .map((stage) => stage.costSummary);
    return combineCostSummaries(
      measured,
      measured.find((cost) => cost.approximate)?.note,
    );
  }

  const graphAttemptCount = Math.max(params.graphAttemptCount, 1);
  const retryCount = Math.max(graphAttemptCount - 1, 0);
  const baseUsage = params.estimate.costSummary.usage;
  const retryInputTokens =
    params.estimate.graphRepairStaticInputTokens !== null
      ? params.estimate.graphRepairStaticInputTokens +
        EXPLANATION_ESTIMATED_OUTPUT_TOKENS +
        GRAPH_ESTIMATED_OUTPUT_TOKENS +
        GRAPH_RETRY_INPUT_BUFFER_TOKENS
      : baseUsage.inputTokens +
        GRAPH_ESTIMATED_OUTPUT_TOKENS +
        GRAPH_RETRY_INPUT_BUFFER_TOKENS;
  const retryUsage: GenerationTokenUsage = {
    inputTokens: retryInputTokens * retryCount,
    outputTokens: GRAPH_ESTIMATED_OUTPUT_TOKENS * retryCount,
    totalTokens:
      (retryInputTokens + GRAPH_ESTIMATED_OUTPUT_TOKENS) * retryCount,
    serviceTier: params.estimate.graphServiceTier,
  };
  return combineCostSummaries(
    [
      params.estimate.costSummary,
      ...params.stageUsages
        .filter(
          (stage) =>
            stage.stage !== "estimate" && stage.costSummary.kind === "estimate",
        )
        .map((stage) => stage.costSummary),
      createCostSummary({
        kind: "estimate",
        model: params.model,
        usage: retryUsage,
        approximate: true,
      }),
    ],
    `Provider usage was unavailable for at least one stage, so this remains an estimate for ${graphAttemptCount} graph-planning attempt${graphAttemptCount === 1 ? "" : "s"}.`,
  );
}
