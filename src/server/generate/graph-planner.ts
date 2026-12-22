import type { GenerationTokenUsage } from "~/features/diagram/cost";
import {
  diagramGraphSchema,
  MAX_GRAPH_ATTEMPTS,
  type DiagramGraph,
  type GenerationSessionAudit,
  type GraphAttemptAudit,
} from "~/features/diagram/graph";
import type { DiagramStreamMessage } from "~/features/diagram/types";
import type { ComplimentaryAdmissionEstimate } from "./complimentary-gate";
import { buildComplimentaryStageTokenEstimate } from "./complimentary-gate";
import {
  GRAPH_REASONING_EFFORT,
  GRAPH_TEXT_VERBOSITY,
} from "./generation-policy";
import { toTaggedMessage } from "./format";
import { applyEdgeEvidence, type EdgeEvidenceContext } from "./edge-evidence";
import {
  formatGraphValidationFeedback,
  normalizeKnownGraphPaths,
  isRepairableWithoutRetry,
  stripUnknownGraphPaths,
  type GraphValidationCategory,
  validateDiagramGraph,
} from "./graph";
import { dropDanglingEdges } from "./graph-connections";
import { completeGraphPaths } from "./graph-paths";
import type { AIProvider } from "./model-config";
import { generateStructuredOutput } from "./openai";
import { createCostSummary } from "./pricing";
import { SYSTEM_GRAPH_PROMPT } from "./prompts";
import {
  withGraph,
  withGraphAttempt,
  withStageUsage,
  withTimelineEvent,
} from "./session-audit";

export interface GenerationUsageAccounting {
  actualUsages: GenerationTokenUsage[];
  // Completed stages; cancelled requests retain separate cost/token estimates.
  hasCompleteMeasuredUsage: boolean;
  completedUnmeasuredTokenEstimate: number;
  pendingModelRequestTokenEstimate: number;
  /**
   * What the first provider used before a backup took over: logged, but never
   * counted against OpenAI's free daily tokens.
   */
  replacedUsages: GenerationTokenUsage[];
}

type StreamSend = (payload: DiagramStreamMessage) => Promise<boolean>;

interface GenerateValidatedGraphParams {
  provider: AIProvider;
  model: string;
  apiKey?: string;
  sessionId: string;
  explanation: string;
  initialGraph?: DiagramGraph;
  fileTree: string;
  fileTreeLookup: Set<string>;
  /** The files the model was shown, to check and fill edge citations. */
  evidence?: EdgeEvidenceContext;
  signal: AbortSignal;
  audit: GenerationSessionAudit;
  complimentaryEstimate: ComplimentaryAdmissionEstimate | null;
  /** Model calls allowed before the graph counts as failed. */
  maxAttempts?: number;
  /** Drop a few arrows to nodes that do not exist instead of failing. */
  dropDanglingEdges?: boolean;
  accounting: GenerationUsageAccounting;
  validationCategoryCounts: Partial<Record<GraphValidationCategory, number>>;
  recordTiming: (stage: string, startedAt: number) => void;
  send: StreamSend;
}

export type ValidatedGraphResult =
  | {
      ok: true;
      audit: GenerationSessionAudit;
      graph: DiagramGraph;
    }
  | {
      ok: false;
      audit: GenerationSessionAudit;
      validationError: string;
    };

export async function generateValidatedGraph(
  params: GenerateValidatedGraphParams,
): Promise<ValidatedGraphResult> {
  const maxAttempts = params.maxAttempts ?? MAX_GRAPH_ATTEMPTS;
  let audit = params.audit;
  let validationFeedback: string | undefined;
  let previousGraphRaw: string | undefined;

  // The files the source index named, which a node may name by its ending.
  const listedPaths = params.evidence
    ? [
        ...params.evidence.readPaths,
        ...Object.values(params.evidence.references).flat(),
      ]
    : [];

  void params.send({
    status: "graph_sent",
    session_id: params.sessionId,
    message: params.initialGraph
      ? "Validating repository graph..."
      : `Sending graph planning request to ${params.model}...`,
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const initialGraph = attempt === 1 ? params.initialGraph : undefined;
    params.signal.throwIfAborted();
    const status = attempt === 1 ? "graph" : "graph_retry";
    const message =
      attempt === 1
        ? "Planning repository graph..."
        : `Retrying graph planning (${attempt}/${maxAttempts})...`;

    audit = withTimelineEvent(audit, status, message);
    void params.send({
      status,
      session_id: params.sessionId,
      message,
      graph_attempts: audit.graphAttempts,
    });

    if (!initialGraph)
      params.accounting.pendingModelRequestTokenEstimate =
        params.complimentaryEstimate
          ? buildComplimentaryStageTokenEstimate(params.complimentaryEstimate, {
              stage: "graph",
              attempt,
            })
          : 0;
    const graphStartedAt = performance.now();
    const {
      output: generatedGraph,
      rawText,
      usage,
    } = initialGraph
      ? {
          output: initialGraph,
          rawText: JSON.stringify(initialGraph),
          usage: null,
        }
      : await generateStructuredOutput({
          provider: params.provider,
          model: params.model,
          systemPrompt: SYSTEM_GRAPH_PROMPT,
          userPrompt: toTaggedMessage(
            attempt === 1
              ? { explanation: params.explanation }
              : {
                  explanation: params.explanation,
                  file_tree: params.fileTree,
                  previous_graph: previousGraphRaw,
                  validation_feedback: validationFeedback,
                },
          ),
          schema: diagramGraphSchema,
          schemaName: "diagram_graph",
          apiKey: params.apiKey,
          reasoningEffort: GRAPH_REASONING_EFFORT,
          textVerbosity: GRAPH_TEXT_VERBOSITY,
          signal: params.signal,
          clientRequestId: `${params.sessionId}:graph:${attempt}`,
        });
    const normalizedGraph = normalizeKnownGraphPaths(
      completeGraphPaths(generatedGraph, params.fileTreeLookup, listedPaths),
      params.fileTreeLookup,
    );
    const { graph, droppedEdgeCount } = params.dropDanglingEdges
      ? dropDanglingEdges(normalizedGraph)
      : { graph: normalizedGraph, droppedEdgeCount: 0 };
    if (!initialGraph)
      params.recordTiming(`graph_attempt_${attempt}`, graphStartedAt);

    if (usage) {
      params.accounting.actualUsages.push(usage);
      params.accounting.pendingModelRequestTokenEstimate = 0;
      audit = withStageUsage(audit, {
        stage: "graph_attempt",
        attempt,
        model: params.model,
        costSummary: createCostSummary({
          kind: "actual",
          model: params.model,
          usage,
          approximate: false,
        }),
        createdAt: new Date().toISOString(),
      });
    } else if (!initialGraph) {
      params.accounting.hasCompleteMeasuredUsage = false;
      params.accounting.completedUnmeasuredTokenEstimate +=
        params.accounting.pendingModelRequestTokenEstimate;
      params.accounting.pendingModelRequestTokenEstimate = 0;
    }

    void params.send({
      status,
      session_id: params.sessionId,
      graph,
    });

    const graphValidationStartedAt = performance.now();
    const graphValidation = validateDiagramGraph(graph, params.fileTreeLookup);
    params.recordTiming(
      `graph_validation_${attempt}`,
      graphValidationStartedAt,
    );
    const validationCategories = [
      ...new Set(graphValidation.issues.map((issue) => issue.category)),
    ];
    for (const category of validationCategories) {
      params.validationCategoryCounts[category] =
        (params.validationCategoryCounts[category] ?? 0) + 1;
    }
    // Unresolvable paths only cost a node its GitHub link (or an edge its
    // citation), so repair them in place. Only structural problems are worth
    // another model call.
    const repairableWithoutRetry = isRepairableWithoutRetry(
      graphValidation.issues,
    );
    const stripped = repairableWithoutRetry
      ? stripUnknownGraphPaths(graph, params.fileTreeLookup)
      : { graph, strippedPathCount: 0, strippedEvidenceCount: 0 };
    const accepted = graphValidation.valid || repairableWithoutRetry;
    const cited =
      accepted && params.evidence
        ? applyEdgeEvidence(
            stripped.graph,
            params.evidence,
            params.fileTreeLookup,
          )
        : null;
    const acceptedGraph = cited?.graph ?? stripped.graph;
    const strippedPathCount = stripped.strippedPathCount;
    const strippedEvidenceCount =
      stripped.strippedEvidenceCount + (cited?.strippedEvidenceCount ?? 0);
    const filledEvidenceCount = cited?.filledEvidenceCount ?? 0;

    const attemptAudit = {
      attempt,
      rawOutput: rawText,
      graph: acceptedGraph,
      validationFeedback: accepted
        ? undefined
        : formatGraphValidationFeedback(graphValidation.issues),
      validationCategories: graphValidation.valid
        ? undefined
        : validationCategories,
      strippedPathCount: strippedPathCount || undefined,
      strippedEvidenceCount: strippedEvidenceCount || undefined,
      filledEvidenceCount: filledEvidenceCount || undefined,
      droppedEdgeCount: droppedEdgeCount || undefined,
      status: accepted ? "succeeded" : "failed",
      createdAt: new Date().toISOString(),
    } satisfies GraphAttemptAudit;

    audit = withGraphAttempt(audit, attemptAudit);

    if (accepted) {
      if (droppedEdgeCount) {
        console.info(
          JSON.stringify({
            event: "generate.graph.edges_dropped",
            session_id: params.sessionId,
            provider: params.provider,
            dropped_edge_count: droppedEdgeCount,
          }),
        );
      }
      const contradictedEdgeCount = cited?.contradictedEdgeCount ?? 0;
      if (strippedPathCount || strippedEvidenceCount || contradictedEdgeCount) {
        console.info(
          JSON.stringify({
            event: "generate.graph.paths_stripped",
            session_id: params.sessionId,
            attempt,
            stripped_path_count: strippedPathCount,
            stripped_evidence_count: strippedEvidenceCount,
            contradicted_edge_count: contradictedEdgeCount,
          }),
        );
      }
      return {
        ok: true,
        audit: withGraph(audit, acceptedGraph),
        graph: acceptedGraph,
      };
    }

    validationFeedback = formatGraphValidationFeedback(graphValidation.issues);
    previousGraphRaw = rawText;
    audit = withTimelineEvent(
      audit,
      "graph_validating",
      `Graph validation failed on attempt ${attempt}/${maxAttempts}.`,
    );
    void params.send({
      status: "graph_validating",
      session_id: params.sessionId,
      message: `Graph validation failed on attempt ${attempt}/${maxAttempts}.`,
      validation_error: validationFeedback,
      graph_attempts: audit.graphAttempts,
    });
  }

  return {
    ok: false,
    audit,
    validationError:
      validationFeedback ??
      "Graph generation failed validation after the maximum number of attempts.",
  };
}
