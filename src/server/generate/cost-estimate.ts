import { toTaggedMessage } from "~/server/generate/format";
import {
  countInputTokens,
  estimateTokens,
  type ReasoningEffort,
} from "~/server/generate/openai";
import {
  EXPLANATION_REASONING_EFFORT,
  getArchitectureReasoningEffort,
  GRAPH_REASONING_EFFORT,
} from "~/server/generate/generation-policy";
import { createEstimateCostSummary } from "~/server/generate/pricing";
import {
  SYSTEM_FIRST_PROMPT,
  SYSTEM_GRAPH_PROMPT,
  getArchitecturePrompt,
} from "~/server/generate/prompts";
import {
  type AIProvider,
  shouldUseExactInputTokenCount,
  getGenerationServiceTier,
  usesSinglePassArchitecture,
  type GenerationServiceTier,
} from "~/server/generate/model-config";

interface CountPromptInputTokensParams {
  provider: AIProvider;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey?: string;
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
  clientRequestId?: string;
}

interface CountPromptInputTokensResult {
  inputTokens: number;
  usedFallback: boolean;
}

export interface GenerationEstimateResult {
  costSummary: ReturnType<typeof createEstimateCostSummary>;
  explanationInputTokens: number;
  graphStaticInputTokens: number;
  graphRepairStaticInputTokens: number | null;
  graphServiceTier?: GenerationServiceTier;
}

async function countPromptInputTokens({
  provider,
  model,
  systemPrompt,
  userPrompt,
  apiKey,
  reasoningEffort,
  signal,
  clientRequestId,
}: CountPromptInputTokensParams): Promise<CountPromptInputTokensResult> {
  signal?.throwIfAborted();

  if (!shouldUseExactInputTokenCount({ provider, apiKey })) {
    return {
      inputTokens: estimateTokens(`${systemPrompt}\n${userPrompt}`),
      usedFallback: true,
    };
  }

  try {
    const inputTokens = await countInputTokens({
      provider,
      model,
      systemPrompt,
      userPrompt,
      apiKey,
      reasoningEffort,
      signal,
      clientRequestId,
    });

    return {
      inputTokens,
      usedFallback: false,
    };
  } catch {
    // Provider failures can safely fall back to the local estimate, but an
    // aborted request must stop all parallel token-count calls immediately.
    // Swallowing the abort here would let the run overrun its deadline.
    signal?.throwIfAborted();

    return {
      inputTokens: estimateTokens(`${systemPrompt}\n${userPrompt}`),
      usedFallback: true,
    };
  }
}

export async function estimateGenerationCost(params: {
  provider: AIProvider;
  model: string;
  analysisModel?: string;
  /** The message the model gets (repository-evidence.ts). */
  prompt: string;
  /** Set for a repository with hardly any code. */
  isSmall?: boolean;
  apiKey?: string;
  includeGraphRepairInputTokens?: boolean;
  signal?: AbortSignal;
  clientRequestId?: string;
}): Promise<GenerationEstimateResult> {
  const singlePass = usesSinglePassArchitecture(params);
  const analysisServiceTier = getGenerationServiceTier({
    ...params,
    model: params.analysisModel ?? params.model,
  });
  const graphServiceTier = getGenerationServiceTier(params);
  const graphPromptWithoutExplanation = toTaggedMessage({
    explanation: "",
  });
  const graphRepairPromptWithoutExplanation = toTaggedMessage({
    explanation: "",
    map: params.prompt,
    previous_graph: "",
    validation_feedback: "",
  });

  const [explanationCount, graphStaticCount, graphRepairStaticCount] =
    await Promise.all([
      countPromptInputTokens({
        provider: params.provider,
        model: params.analysisModel ?? params.model,
        systemPrompt: singlePass
          ? getArchitecturePrompt(params.isSmall)
          : SYSTEM_FIRST_PROMPT,
        userPrompt: params.prompt,
        apiKey: params.apiKey,
        reasoningEffort: singlePass
          ? getArchitectureReasoningEffort(params.analysisModel ?? params.model)
          : EXPLANATION_REASONING_EFFORT,
        signal: params.signal,
        clientRequestId: params.clientRequestId
          ? `${params.clientRequestId}:explanation`
          : undefined,
      }),
      countPromptInputTokens({
        provider: params.provider,
        model: params.model,
        systemPrompt: SYSTEM_GRAPH_PROMPT,
        userPrompt: graphPromptWithoutExplanation,
        apiKey: params.apiKey,
        reasoningEffort: GRAPH_REASONING_EFFORT,
        signal: params.signal,
        clientRequestId: params.clientRequestId
          ? `${params.clientRequestId}:graph`
          : undefined,
      }),
      params.includeGraphRepairInputTokens
        ? countPromptInputTokens({
            provider: params.provider,
            model: params.model,
            systemPrompt: SYSTEM_GRAPH_PROMPT,
            userPrompt: graphRepairPromptWithoutExplanation,
            apiKey: params.apiKey,
            reasoningEffort: GRAPH_REASONING_EFFORT,
            signal: params.signal,
            clientRequestId: params.clientRequestId
              ? `${params.clientRequestId}:graph-repair`
              : undefined,
          })
        : Promise.resolve(null),
    ]);

  const noteParts = [
    singlePass
      ? "Estimate assumes one architecture request and the estimated output usage; repairs and actual usage may cost more."
      : "Estimate assumes one graph-planning attempt and the estimated output usage; actual usage may be higher.",
  ];
  if (
    explanationCount.usedFallback ||
    graphStaticCount.usedFallback ||
    graphRepairStaticCount?.usedFallback
  ) {
    noteParts.push(
      "Some input tokens were approximated with a conservative local fallback.",
    );
  }

  const costSummary = createEstimateCostSummary({
    model: params.model,
    analysisModel: params.analysisModel,
    analysisServiceTier,
    graphServiceTier,
    singlePass,
    explanationInputTokens: explanationCount.inputTokens,
    graphStaticInputTokens: graphStaticCount.inputTokens,
    approximate: true,
    note: noteParts.join(" "),
  });

  return {
    costSummary,
    graphServiceTier,
    explanationInputTokens: explanationCount.inputTokens,
    graphStaticInputTokens: graphStaticCount.inputTokens,
    graphRepairStaticInputTokens: graphRepairStaticCount?.inputTokens ?? null,
  };
}
