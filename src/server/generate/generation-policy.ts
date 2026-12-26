// A direct source-grounded pass keeps generation responsive without costly
// model escalation. Repairs get additional reasoning only when validation fails.
export const EXPLANATION_REASONING_EFFORT = "low" as const;
// One recovery attempt leaves room for repository ingestion and rendering.
export const ARCHITECTURE_SLOW_RETRY_MS = 18_000;
// Ember often starts streaming well before 18s but needs longer to finish
// the graph. Give recent progress more time, bounded even for a trickle.
export const EMBER_RETRY = {
  retryAfterMs: 25_000,
  extendOnProgress: { idleMs: 12_000, maxMs: 45_000 },
} as const;
// GPT-6 Luna and DeepSeek V4.1 Flash both have their first words in under 1 s
// and the whole diagram in 2 to 4. One that is writing may go on while words
// keep coming.
export const FIRST_MODEL_RETRY = {
  retryAfterMs: 7_000,
  extendOnProgress: { idleMs: 6_000, maxMs: 25_000 },
} as const;
// GPT-6 Luna needs no thinking here: the repository map says who uses whom, and
// the arrows are checked against the code. Its first words come in 0.4 s
// instead of 3, on 40% fewer tokens, and it draws more of the core modules
// (experiments/diagram-map). Structural repairs still think at medium. Muse
// Ember at medium took 6.8 s against 5.3 s and needed repairs low never did
// (experiments/diagram-ember). Its own default is max.
export function getArchitectureReasoningEffort(
  model: string,
): "none" | "low" | "medium" {
  if (/^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/i.test(model.trim())) return "none";
  return /^muse-ember(?:-\d+(?:\.\d+)?)?$/i.test(model.trim())
    ? "low"
    : "medium";
}
export const GRAPH_REASONING_EFFORT = "medium" as const;

export const EXPLANATION_TEXT_VERBOSITY = "low" as const;
export const GRAPH_TEXT_VERBOSITY = "low" as const;

// Cost and quota reservation estimates only. Provider requests deliberately omit
// max_output_tokens so reasoning and output can finish beyond these estimates.
export const EXPLANATION_ESTIMATED_OUTPUT_TOKENS = 8_000;
export const GRAPH_ESTIMATED_OUTPUT_TOKENS = 6_000;
export const GRAPH_RETRY_INPUT_BUFFER_TOKENS = 2_000;

// GPT-6 Luna and the GPT-5.6 models accept 922K input tokens. The prompt is
// already bounded by repository-context.ts, so this only stops a request the
// model would reject, with headroom for a graph repair.
export const MAX_GENERATION_INPUT_TOKENS = 900_000;
