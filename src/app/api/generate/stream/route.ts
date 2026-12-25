import {
  readingWorth,
  selectAnalysisModel,
} from "~/server/generate/repository-context";
import { readRepositoryEvidence } from "~/server/generate/repository-evidence";
import {
  architectureOutputSchema,
  architectureRequestSchema,
  expandArchitectureOutput,
  readArchitectureProgress,
} from "~/server/generate/architecture-output";
import { after } from "next/server";

import type { GenerationTokenUsage } from "~/features/diagram/cost";
import { modelDisplayName } from "~/features/diagram/model-name";
import type { DiagramStreamMessage } from "~/features/diagram/types";
import type { ArtifactVisibility } from "~/server/storage/types";
import {
  admitComplimentaryQuota,
  buildComplimentaryAdmissionTokens,
  buildComplimentaryStageTokenEstimate,
  getFreeFirstLimitTokens,
  getComplimentaryDenialMessage,
  getComplimentaryModelMismatchMessage,
  getComplimentaryProviderMismatchMessage,
  mayUseFreeTokensFirst,
  modelMatchesComplimentaryFamily,
  readComplimentaryMode,
  readSettledFreeTokens,
  shouldApplyComplimentaryGate,
  type ComplimentaryAdmissionEstimate,
  type ComplimentaryQuotaReservation,
  type SettledFreeTokens,
} from "~/server/generate/complimentary-gate";
import {
  estimateGenerationCost,
  type GenerationEstimateResult,
} from "~/server/generate/cost-estimate";
import {
  isOpenAiOutOfCredit,
  normalizeGenerationError,
  UnusableGraphError,
} from "~/server/generate/errors";
import {
  describeFallback,
  type GenerationFallback,
} from "~/server/generate/fallback-reason";
import { createFinalGenerationCostSummary } from "~/server/generate/final-cost";
import {
  startGenerationCancellationPolling,
  unregisterActiveGeneration,
} from "~/server/generate/cancellation";
import {
  EXPLANATION_REASONING_EFFORT,
  EXPLANATION_ESTIMATED_OUTPUT_TOKENS,
  MAX_GENERATION_INPUT_TOKENS,
  ARCHITECTURE_SLOW_RETRY_MS,
  EMBER_RETRY,
  FIRST_MODEL_RETRY,
  getArchitectureReasoningEffort,
  EXPLANATION_TEXT_VERBOSITY,
} from "~/server/generate/generation-policy";
import { extractTaggedSection } from "~/server/generate/format";
import {
  getGithubData,
  REPOSITORY_TOO_LARGE_ERROR,
} from "~/server/generate/github";
import {
  buildFileTreeLookup,
  compileDiagramGraph,
  type GraphValidationCategory,
} from "~/server/generate/graph";
import { isBarelyConnected } from "~/server/generate/graph-connections";
import {
  generateValidatedGraph,
  type GenerationUsageAccounting,
} from "~/server/generate/graph-planner";
import {
  getGenerationServiceTier,
  getModel,
  getGenerationProvider,
  hasBedrockBackup,
  LUNA_MODEL,
  shouldUseExactInputTokenCount,
  usesSinglePassArchitecture,
} from "~/server/generate/model-config";
import { withSlowRequestRetry } from "~/server/generate/slow-request-retry";
import { estimateTokens, streamCompletion } from "~/server/generate/openai";
import {
  SYSTEM_FIRST_PROMPT,
  getArchitecturePrompt,
} from "~/server/generate/prompts";
import type { SuccessfulDiagramState } from "~/server/storage/generation-persistence";
import { sameRepositoryName } from "~/lib/repository-name";
import {
  createGenerationSessionAudit,
  toTerminalSessionAudit,
  withCompiledDiagram,
  withEstimatedCost,
  withExplanation,
  withFinalCost,
  withFailure,
  withStageUsage,
  withSuccess,
  withTimelineEvent,
} from "~/server/generate/session-audit";
import { coalesceTextChunks } from "~/server/generate/stream-buffer";
import {
  createGenerationSseWriter,
  type GenerationStreamState,
} from "~/server/generate/sse-writer";
import {
  assertModelPricingAvailable,
  createCostSummary,
} from "~/server/generate/pricing";
import { admitGenerationRequest } from "~/server/generate/request-admission";
import {
  finalizeGenerationStream,
  logGenerationFinished,
  settleFreeTokens,
  type FreeTokensFirst,
} from "~/server/generate/stream-finalization";
import { readControls } from "~/server/admin/controls";
import { errorText } from "~/server/log";
import { emitLiveEvent, requestOrigin } from "~/server/admin/live-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Reserve enough of Vercel's 300s budget for quota reconciliation and a
// contention-safe R2 write even when an upstream generation runs unusually long.
const GENERATION_DEADLINE_MS = 220_000;
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

/** The visitor has already been told why the run ends here. */
class GenerationStoppedError extends Error {}

function createAbortError() {
  return new DOMException("Generation aborted.", "AbortError");
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : createAbortError();
  }
}

export async function POST(request: Request) {
  const admission = await admitGenerationRequest(request);
  if (!admission.admitted) {
    return admission.response;
  }
  const {
    username,
    repo,
    apiKey,
    githubPat,
    githubStorageKey,
    sessionId,
    cancelToken,
    cancellationRegistered,
    rateLimitedClientIp,
    rateLimitedWindowStartSeconds,
  } = admission.value;
  // A private repository's name stays off the operator's live feed: a run is
  // announced once GitHub has confirmed the repository public, and a run
  // with the visitor's own GitHub token is labelled private throughout.
  let liveLabel = githubPat?.trim() ? "a private repository" : "a repository";
  let liveStarted = false;
  const generationAbortController = new AbortController();
  const deadlineSignal = AbortSignal.timeout(GENERATION_DEADLINE_MS);
  const postResponseTasks: Array<() => Promise<void>> = [];
  if (cancellationRegistered && cancelToken) {
    postResponseTasks.push(async () => {
      try {
        await unregisterActiveGeneration(sessionId, cancelToken);
      } catch {
        console.warn(
          JSON.stringify({
            event: "generate.cancellation.cleanup_failed",
            session_id: sessionId,
            error: "Active cancellation registration cleanup failed.",
          }),
        );
      }
    });
  }
  let abortCause: "client" | "deadline" | null = null;
  const streamState: GenerationStreamState = {
    streamClosed: false,
    wasCancelled: false,
  };
  let notifyStreamPull: () => void = () => undefined;
  let resolveGenerationDone!: () => void;
  const generationDone = new Promise<void>((resolve) => {
    resolveGenerationDone = resolve;
  });

  const abortGeneration = (cause: "client" | "deadline") => {
    abortCause ??= cause;
    if (!generationAbortController.signal.aborted) {
      generationAbortController.abort(
        cause === "deadline"
          ? new DOMException("Generation deadline exceeded.", "TimeoutError")
          : createAbortError(),
      );
    }
    // Release any writer waiting on downstream backpressure. Normal writes
    // will observe the aborted signal and stop; a bounded terminal timeout
    // event may still be enqueued so a connected reader gets the final state.
    notifyStreamPull();
  };
  const handleRequestAbort = () => abortGeneration("client");
  const handleDeadline = () => abortGeneration("deadline");
  const stopCancellationPolling = cancellationRegistered
    ? startGenerationCancellationPolling({
        sessionId,
        onCancelled: () => abortGeneration("client"),
      })
    : () => undefined;

  request.signal.addEventListener("abort", handleRequestAbort, { once: true });
  deadlineSignal.addEventListener("abort", handleDeadline, { once: true });
  // Listeners attached to an already-aborted signal never fire, and the client
  // may have disconnected while admission was performing Redis round trips.
  if (request.signal.aborted) {
    handleRequestAbort();
  }

  after(async () => {
    await generationDone;
    if (!postResponseTasks.length) {
      return;
    }
    const postResponseStartedAt = performance.now();
    const results = await Promise.allSettled(
      postResponseTasks.map((task) => task()),
    );
    console.info(
      JSON.stringify({
        event: "generate.post_response.finished",
        session_id: sessionId,
        task_count: results.length,
        rejected_task_count: results.filter(
          (result) => result.status === "rejected",
        ).length,
        elapsed_ms: Math.round(performance.now() - postResponseStartedAt),
      }),
    );
  });

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const {
        close: closeStream,
        notifyPull,
        send,
        sendComment,
      } = createGenerationSseWriter({
        controller,
        signal: generationAbortController.signal,
        state: streamState,
        getAbortCause: () => abortCause,
        abortGeneration,
      });
      notifyStreamPull = notifyPull;

      void sendComment(`connected ${sessionId}`);
      const heartbeat = setInterval(
        () => void sendComment("keep-alive"),
        SSE_HEARTBEAT_INTERVAL_MS,
      );

      const run = async () => {
        let audit = createGenerationSessionAudit({
          sessionId,
          provider: "unknown",
          model: "unknown",
        });
        let estimate: GenerationEstimateResult | null = null;
        // What this run holds of OpenAI's free daily tokens, set while Luna
        // draws on GitDiagram's key.
        const quota: {
          estimate: ComplimentaryAdmissionEstimate | null;
          reservation: ComplimentaryQuotaReservation | null;
        } = { estimate: null, reservation: null };
        let fallback: GenerationFallback | null = null;
        let freeTokens: FreeTokensFirst = null;
        let freeTokensHoldSkipped = false;
        const accounting: GenerationUsageAccounting = {
          actualUsages: [],
          hasCompleteMeasuredUsage: true,
          completedUnmeasuredTokenEstimate: 0,
          pendingModelRequestTokenEstimate: 0,
          replacedUsages: [],
        };
        // Ends a download nobody waits for any more, whatever ended the run.
        const reading = new AbortController();
        const readingSignal = AbortSignal.any([
          generationAbortController.signal,
          reading.signal,
        ]);
        let terminalPayload: DiagramStreamMessage | null = null;
        let terminalErrorCode: string | null = null;
        let repositoryVerified = false;
        let successfulDiagramState: SuccessfulDiagramState | null = null;
        const invocationStartedAt = performance.now();
        const stageTimingsMs: Record<string, number> = {};
        const graphValidationCategoryCounts: Partial<
          Record<GraphValidationCategory, number>
        > = {};
        let storageVisibility: ArtifactVisibility = githubPat?.trim()
          ? "private"
          : "public";

        const recordTiming = (stage: string, startedAt: number) => {
          stageTimingsMs[stage] = Math.round(performance.now() - startedAt);
        };

        const queueTerminal = (payload: DiagramStreamMessage) => {
          terminalPayload = payload;
          terminalErrorCode =
            typeof payload.error_code === "string" ? payload.error_code : null;
        };

        try {
          throwIfAborted(generationAbortController.signal);
          send({
            status: "started",
            session_id: audit.sessionId,
            message: "Fetching repository data...",
          });
          // Read while the live switches are: both are a long way from some
          // visitors, and hardly any run is stopped by a switch.
          const githubStartedAt = performance.now();
          const githubRead = getGithubData(
            username,
            repo,
            githubPat,
            readingSignal,
            { keepFromArchive: readingWorth },
          );
          githubRead.catch(() => undefined);
          const complimentaryOnly = await readComplimentaryMode();
          let provider = getGenerationProvider({
            apiKey,
            complimentaryOnly,
            sarvamDiagrams: !apiKey && (await readControls()).sarvamDiagrams,
          });
          let model = getModel(provider);
          audit = { ...audit, provider, model };
          assertModelPricingAvailable(model);

          console.info(
            JSON.stringify({
              event: "generate.stream.started",
              session_id: audit.sessionId,
              used_own_ai_key: Boolean(apiKey),
              used_private_github_token: Boolean(githubPat),
            }),
          );
          const announceStarted = () => {
            liveStarted = true;
            void emitLiveEvent({
              kind: "diagram.started",
              repo: liveLabel,
              ownKey: Boolean(apiKey),
              job: { id: audit.sessionId, state: "start", label: liveLabel },
              ...requestOrigin(request),
            });
          };

          // Ends a run that free-only mode does not allow, before OpenAI is
          // asked for anything.
          const stopForFreeMode = (
            error: string,
            errorCode: string,
            quotaResetAt?: string,
          ) => {
            audit = withFailure(
              {
                ...audit,
                provider,
                model,
                quotaStatus: "denied",
                ...(quotaResetAt ? { quotaResetAt } : {}),
              },
              { failureStage: "started", validationError: error },
            );
            queueTerminal({
              status: "error",
              session_id: audit.sessionId,
              error,
              error_code: errorCode,
              failure_stage: "started",
              validation_error: error,
              ...(quotaResetAt ? { quota_reset_at: quotaResetAt } : {}),
              cost_summary: audit.finalCost ?? audit.estimatedCost,
              latest_session_audit: audit,
            });
            throw new GenerationStoppedError(errorCode);
          };
          const assertFreeModel = () => {
            if (provider !== "openai")
              stopForFreeMode(
                getComplimentaryProviderMismatchMessage(),
                "COMPLIMENTARY_GATE_PROVIDER_MISMATCH",
              );
            if (!modelMatchesComplimentaryFamily(model))
              stopForFreeMode(
                getComplimentaryModelMismatchMessage(),
                "COMPLIMENTARY_GATE_MODEL_MISMATCH",
              );
          };
          // Sarvam's diagrams use none of OpenAI's free tokens. If Luna has to
          // take over, that run is checked and counted then.
          if (complimentaryOnly && !apiKey && provider !== "sarvam")
            assertFreeModel();

          // Once the day's free tokens are gone, a hold is a trip that only
          // answers no, so the count is read while GitHub is. Nobody waits for
          // it: late or failed, the hold is asked for as usual. It says nothing
          // about the repository, and a private one never uses it.
          const early: { settled?: SettledFreeTokens } = {};
          if (
            !apiKey &&
            !complimentaryOnly &&
            mayUseFreeTokensFirst({ provider, isPrivate: false })
          )
            void readSettledFreeTokens().then(
              (settled) => {
                early.settled = settled;
              },
              () => undefined,
            );

          const githubData = await githubRead;
          repositoryVerified = true;
          recordTiming("github", githubStartedAt);
          storageVisibility = githubData.isPrivate ? "private" : "public";
          if (!githubPat?.trim() && !githubData.isPrivate)
            liveLabel = `${username}/${repo}`;
          announceStarted();
          let analysisModel = selectAnalysisModel({
            provider,
            model,
            apiKey,
          });
          const singlePass = usesSinglePassArchitecture({
            provider,
            model,
            apiKey,
          });
          const sourceStartedAt = performance.now();
          const evidence = await readRepositoryEvidence({
            username,
            repo,
            githubData,
            githubPat,
            signal: generationAbortController.signal,
          });
          recordTiming("source_context", sourceStartedAt);
          audit = {
            ...audit,
            analysisModel,
            // The most important ones; the whole list can be thousands.
            sourcePaths: evidence.map.ranked
              .filter((path) => evidence.map.links.has(path))
              .slice(0, 12),
            unavailableSourceCount: evidence.unavailableCount,
          };
          const estimateStartedAt = performance.now();
          // Asked again when a backup takes over: only OpenAI is gated.
          const appliesComplimentaryGate = () =>
            shouldApplyComplimentaryGate({
              enabled: complimentaryOnly,
              provider,
              apiKey,
            });
          const estimateCurrentModel = () =>
            estimateGenerationCost({
              provider,
              model,
              analysisModel,
              prompt: evidence.prompt,
              isSmall: evidence.isSmall,
              apiKey,
              preferExactInputTokenCount: shouldUseExactInputTokenCount({
                provider,
                apiKey,
              }),
              signal: generationAbortController.signal,
              clientRequestId: `${audit.sessionId}:estimate`,
              includeGraphRepairInputTokens: !apiKey,
            });
          // Holds tokens of the daily number for Luna. Every Luna call on
          // GitDiagram's key goes through here, so that number stays true.
          const holdTokens = async (
            current: GenerationEstimateResult,
            options: {
              tokenLimit?: number;
              oneRequest?: boolean;
              settledEarlier?: SettledFreeTokens;
            } = {},
          ) => {
            if (current.graphRepairStaticInputTokens === null) {
              throw new Error(
                "Complimentary quota estimation is missing graph repair input.",
              );
            }
            const held: ComplimentaryAdmissionEstimate = {
              explanationInputTokens: current.explanationInputTokens,
              graphStaticInputTokens: current.graphStaticInputTokens,
              graphRepairStaticInputTokens:
                current.graphRepairStaticInputTokens,
            };
            const admission = await admitComplimentaryQuota({
              model: LUNA_MODEL,
              requestedTokens: options.oneRequest
                ? buildComplimentaryStageTokenEstimate(held, {
                    stage: "explanation",
                  })
                : buildComplimentaryAdmissionTokens(held),
              tokenLimit: options.tokenLimit,
              settledEarlier: options.settledEarlier,
            });
            if (admission.admitted) {
              quota.estimate = held;
              quota.reservation = admission.reservation;
              audit = {
                ...audit,
                quotaStatus: "admitted",
                quotaBucket: admission.reservation.quotaBucket,
                quotaDateUtc: admission.reservation.quotaDateUtc,
                quotaResetAt: admission.reservation.quotaResetAt,
              };
            }
            return admission;
          };
          // Before Luna draws. In free-only mode the run ends here when the
          // free tokens are used up; otherwise it is only counted, and a
          // count that fails stops nothing.
          const holdTokensForLuna = async (
            current: GenerationEstimateResult,
          ) => {
            if (appliesComplimentaryGate()) {
              const admission = await holdTokens(current);
              if (!admission.admitted)
                stopForFreeMode(
                  admission.message || getComplimentaryDenialMessage(),
                  "DAILY_FREE_TOKEN_LIMIT_REACHED",
                  admission.quotaResetAt,
                );
              return;
            }
            if (
              apiKey ||
              provider !== "openai" ||
              !modelMatchesComplimentaryFamily(model)
            )
              return;
            try {
              await holdTokens(current, { tokenLimit: Infinity });
            } catch (error) {
              console.warn(
                JSON.stringify({
                  event: "generate.quota.count_failed",
                  session_id: audit.sessionId,
                  error: errorText(error),
                }),
              );
            }
          };
          estimate = await estimateCurrentModel();
          // A public diagram is Luna's while today's free tokens last. When
          // they are gone or cannot be counted, Sarvam draws it as usual.
          if (
            mayUseFreeTokensFirst({
              provider,
              isPrivate: githubData.isPrivate,
            }) &&
            estimate.explanationInputTokens < MAX_GENERATION_INPUT_TOKENS
          ) {
            try {
              const admission = await holdTokens(estimate, {
                tokenLimit: getFreeFirstLimitTokens(),
                oneRequest: true,
                settledEarlier: early.settled,
              });
              freeTokens = admission.admitted ? "used" : "used_up";
              freeTokensHoldSkipped =
                !admission.admitted && Boolean(admission.holdSkipped);
            } catch (error) {
              freeTokens = "unreachable";
              console.warn(
                JSON.stringify({
                  event: "generate.free_tokens.unreachable",
                  session_id: audit.sessionId,
                  error: errorText(error),
                }),
              );
            }
            if (freeTokens === "used") {
              provider = "openai";
              model = analysisModel = LUNA_MODEL;
              audit = { ...audit, analysisModel };
              estimate = await estimateCurrentModel();
            }
          }
          recordTiming("estimate", estimateStartedAt);
          const tokenCount = estimate.explanationInputTokens;

          audit = withStageUsage(
            withEstimatedCost(
              {
                ...audit,
                provider,
                model,
              },
              estimate.costSummary,
            ),
            {
              stage: "estimate",
              model,
              costSummary: estimate.costSummary,
              createdAt: new Date().toISOString(),
            },
          );

          send({
            status: "started",
            session_id: audit.sessionId,
            message: "Starting generation process...",
            cost_summary: estimate.costSummary,
          });

          throwIfAborted(generationAbortController.signal);
          if (tokenCount >= MAX_GENERATION_INPUT_TOKENS) {
            const error = REPOSITORY_TOO_LARGE_ERROR;
            audit = withFailure(audit, {
              failureStage: "started",
              validationError: error,
            });
            queueTerminal({
              status: "error",
              session_id: audit.sessionId,
              error,
              error_code: "TOKEN_LIMIT_EXCEEDED",
              validation_error: error,
              failure_stage: "started",
              cost_summary: audit.finalCost ?? audit.estimatedCost,
              latest_session_audit: audit,
            });
            return;
          }

          if (!quota.reservation) await holdTokensForLuna(estimate);

          audit = withTimelineEvent(
            audit,
            "explanation_sent",
            `Sending explanation request to ${model}...`,
          );
          send({
            status: "explanation_sent",
            session_id: audit.sessionId,
            message: `Sending explanation request to ${analysisModel}...`,
          });
          throwIfAborted(generationAbortController.signal);

          audit = withTimelineEvent(
            audit,
            "explanation",
            "Analyzing repository structure...",
          );
          send({
            status: "explanation",
            session_id: audit.sessionId,
            source_file_count: evidence.readPaths.length,
            message: "Analyzing repository structure...",
          });

          let explanationResponse = "";
          let streamedExplanationLength = 0;
          let graphProgressAnnounced = false;
          const explanationInputTokens = estimate.explanationInputTokens;
          const explanationStartedAt = performance.now();
          let recordedFirstExplanationChunk = false;
          // The model that takes over when the first one can't, once.
          const lunaFirst = freeTokens === "used";
          const emberFirst = provider === "meta";
          const backup =
            !singlePass || apiKey?.trim()
              ? null
              : lunaFirst
                ? "sarvam"
                : provider === "sarvam" || emberFirst
                  ? "openai"
                  : null;
          // OpenAI is asked first every time, so a top-up takes effect at once.
          const shouldUseBedrock = (error: unknown) =>
            provider === "openai" &&
            !backup &&
            singlePass &&
            !apiKey?.trim() &&
            !complimentaryOnly &&
            hasBedrockBackup() &&
            isOpenAiOutOfCredit(error);
          const planGraph = async (signal: AbortSignal) => {
            recordTiming(
              singlePass ? "architecture" : "explanation",
              explanationStartedAt,
            );

            const architecture = singlePass
              ? architectureOutputSchema.parse(JSON.parse(explanationResponse))
              : null;
            const explanation =
              architecture?.explanation ??
              extractTaggedSection(explanationResponse, "explanation");
            if (!explanation.trim()) {
              throw new Error(
                "OpenAI explanation generation returned no usable output.",
              );
            }
            audit = withExplanation(audit, explanation);

            const fileTreeLookup = buildFileTreeLookup(githubData.fileTree);
            const graphResult = await generateValidatedGraph({
              provider,
              model,
              apiKey,
              sessionId: audit.sessionId,
              explanation,
              initialGraph: architecture
                ? expandArchitectureOutput(architecture, evidence.map)
                : undefined,
              // The other model draws a wrong graph again sooner than this one
              // repairs it, and a repair would not fit what Luna holds.
              ...(provider === "sarvam" || (lunaFirst && !fallback)
                ? { maxAttempts: 1 }
                : {}),
              map: evidence.map.text,
              fileTreeLookup,
              evidence: {
                readPaths: evidence.readPaths,
                references: Object.fromEntries(
                  Array.from(evidence.map.links, ([path, links]) => [
                    path,
                    links.map(({ target }) => target),
                  ]),
                ),
              },
              signal,
              audit,
              complimentaryEstimate: quota.estimate,
              accounting,
              validationCategoryCounts: graphValidationCategoryCounts,
              recordTiming,
              send,
            });
            audit = graphResult.audit;
            return { explanation, graphResult };
          };

          const earlyPlan = await withSlowRequestRetry({
            retryOnError: (error) => backup !== null || shouldUseBedrock(error),
            signal: generationAbortController.signal,
            ...(backup
              ? emberFirst
                ? EMBER_RETRY
                : FIRST_MODEL_RETRY
              : {
                  retryAfterMs: singlePass
                    ? ARCHITECTURE_SLOW_RETRY_MS
                    : undefined,
                }),
            onRetry: async (reason, error) => {
              const next =
                backup ??
                (reason === "error" && shouldUseBedrock(error)
                  ? "bedrock"
                  : null);
              const nextModel =
                next === "openai" ? LUNA_MODEL : next && getModel(next);
              const message = !nextModel
                ? "Retrying a slow model request..."
                : next === "bedrock"
                  ? "Using our backup model, Qwen3 Coder. This takes about 25 seconds."
                  : `The first model couldn't finish. Drawing it with ${modelDisplayName(nextModel)} instead.`;
              if (next && nextModel) {
                const replaced = describeFallback({
                  from: provider,
                  timedOut: reason === "slow",
                  error,
                });
                fallback = replaced;
                console.warn(
                  JSON.stringify({
                    event: "generate.stream.fallback",
                    session_id: audit.sessionId,
                    from: replaced.from,
                    to: next,
                    reason: replaced.reason,
                    upstream_status: replaced.status,
                    elapsed_ms: Math.round(
                      performance.now() - explanationStartedAt,
                    ),
                    stage: audit.stage,
                  }),
                );
                // An answer cut short is billed without saying how much. A
                // refused request (it has a status) costs nothing, and a
                // finished one is already in the audit.
                const finished = accounting.actualUsages.length > 0;
                if (!finished && replaced.status === undefined) {
                  // Most of a slow answer is thinking, which is billed but
                  // never shown.
                  const outputTokens =
                    replaced.reason === "slow"
                      ? EXPLANATION_ESTIMATED_OUTPUT_TOKENS
                      : estimateTokens(explanationResponse);
                  audit = withStageUsage(audit, {
                    stage: "explanation",
                    attempt: 1,
                    model: analysisModel,
                    costSummary: createCostSummary({
                      kind: "estimate",
                      approximate: true,
                      model: analysisModel,
                      usage: {
                        inputTokens: explanationInputTokens,
                        outputTokens,
                        totalTokens: explanationInputTokens + outputTokens,
                      },
                      note: "Includes estimated usage for a first model that did not finish; the provider did not return its token usage.",
                    }),
                    createdAt: new Date().toISOString(),
                  });
                }
                // Luna went first: what it used counts, whatever draws next.
                if (quota.reservation) {
                  if (!finished && replaced.status === undefined)
                    accounting.completedUnmeasuredTokenEstimate +=
                      accounting.pendingModelRequestTokenEstimate;
                  accounting.pendingModelRequestTokenEstimate = 0;
                  audit = await settleFreeTokens({
                    accounting,
                    audit,
                    recordTiming,
                    reservation: quota.reservation,
                    wasCancelled: false,
                  });
                  quota.reservation = null;
                  quota.estimate = null;
                }
                accounting.replacedUsages = accounting.actualUsages;
                accounting.actualUsages = [];
                accounting.hasCompleteMeasuredUsage = true;
                accounting.completedUnmeasuredTokenEstimate = 0;
                accounting.pendingModelRequestTokenEstimate = 0;
                provider = next;
                model = analysisModel = nextModel;
                estimate = await estimateCurrentModel();
                audit = withEstimatedCost(
                  {
                    ...audit,
                    provider,
                    model,
                    analysisModel,
                    graphAttempts: [],
                    graph: null,
                    explanation: undefined,
                  },
                  estimate.costSummary,
                );
                if (appliesComplimentaryGate()) assertFreeModel();
                await holdTokensForLuna(estimate);
              } else {
                // Disconnecting a foreground response cancels it, but OpenAI
                // does not return its partial usage. Keep that spend visible as
                // an estimate and include it in quota settlement.
                const interruptedCost = createCostSummary({
                  kind: "estimate",
                  approximate: true,
                  model: analysisModel,
                  usage: {
                    inputTokens: explanationInputTokens,
                    outputTokens: EXPLANATION_ESTIMATED_OUTPUT_TOKENS,
                    totalTokens:
                      explanationInputTokens +
                      EXPLANATION_ESTIMATED_OUTPUT_TOKENS,
                    serviceTier: getGenerationServiceTier({
                      provider,
                      model: analysisModel,
                      apiKey,
                    }),
                  },
                  note: "Includes estimated usage for a cancelled slow request; the provider did not return its token usage.",
                });
                accounting.completedUnmeasuredTokenEstimate +=
                  interruptedCost.usage.totalTokens;
                accounting.pendingModelRequestTokenEstimate = 0;
                audit = withStageUsage(audit, {
                  stage: "explanation",
                  attempt: 1,
                  model: analysisModel,
                  costSummary: interruptedCost,
                  createdAt: new Date().toISOString(),
                });
              }
              audit = withTimelineEvent(audit, "explanation", message);
              explanationResponse = "";
              streamedExplanationLength = 0;
              graphProgressAnnounced = false;
              await send({
                status: "explanation",
                session_id: audit.sessionId,
                explanation: "",
                message,
                ...(fallback ? { notice: message } : {}),
              });
            },
            run: async (signal, attempt, reportProgress) => {
              accounting.pendingModelRequestTokenEstimate = quota.estimate
                ? buildComplimentaryStageTokenEstimate(quota.estimate, {
                    stage: "explanation",
                  })
                : 0;
              const explanationStream = await streamCompletion({
                provider,
                model: analysisModel,
                systemPrompt: singlePass
                  ? getArchitecturePrompt(evidence.isSmall)
                  : SYSTEM_FIRST_PROMPT,
                ...(singlePass
                  ? {
                      outputSchema: architectureRequestSchema(evidence.isSmall),
                    }
                  : {}),
                userPrompt: evidence.prompt,
                apiKey,
                reasoningEffort: singlePass
                  ? getArchitectureReasoningEffort(analysisModel)
                  : EXPLANATION_REASONING_EFFORT,
                textVerbosity: EXPLANATION_TEXT_VERBOSITY,
                signal,
                clientRequestId: `${audit.sessionId}:explanation${attempt === 1 ? "" : ":retry"}`,
              });
              for await (const chunk of coalesceTextChunks(
                explanationStream.stream,
              )) {
                throwIfAborted(signal);
                // Count graph JSON too, even after the visible overview ends.
                reportProgress?.();
                explanationResponse += chunk;
                const progress = singlePass
                  ? readArchitectureProgress(explanationResponse)
                  : null;
                const visibleChunk = progress
                  ? progress.text.slice(streamedExplanationLength)
                  : chunk;
                if (visibleChunk && !recordedFirstExplanationChunk) {
                  recordTiming("explanation_first_chunk", explanationStartedAt);
                  recordedFirstExplanationChunk = true;
                }
                if (visibleChunk)
                  await send({
                    status: "explanation_chunk",
                    session_id: audit.sessionId,
                    chunk: visibleChunk,
                  });
                if (progress)
                  streamedExplanationLength = Math.max(
                    streamedExplanationLength,
                    progress.text.length,
                  );
                if (progress?.complete && !graphProgressAnnounced) {
                  graphProgressAnnounced = true;
                  audit = withTimelineEvent(
                    audit,
                    "graph",
                    "Mapping repository architecture...",
                  );
                  await send({
                    status: "graph",
                    session_id: audit.sessionId,
                    message: "Mapping repository architecture...",
                  });
                }
              }
              let explanationUsage: GenerationTokenUsage | null = null;
              try {
                explanationUsage = await explanationStream.usagePromise;
              } catch {
                accounting.hasCompleteMeasuredUsage = false;
              }
              if (explanationUsage) {
                accounting.actualUsages.push(explanationUsage);
                accounting.pendingModelRequestTokenEstimate = 0;
                audit = withStageUsage(audit, {
                  stage: "explanation",
                  attempt,
                  model: analysisModel,
                  costSummary: createCostSummary({
                    kind: "actual",
                    model: analysisModel,
                    usage: explanationUsage,
                    approximate: false,
                  }),
                  createdAt: new Date().toISOString(),
                });
              } else {
                accounting.hasCompleteMeasuredUsage = false;
                accounting.completedUnmeasuredTokenEstimate +=
                  accounting.pendingModelRequestTokenEstimate;
                accounting.pendingModelRequestTokenEstimate = 0;
              }
              // Judge the first model's graph (and let Ember repair its own)
              // under the same timer and retry budget.
              // Luna's normal slow-request timer covers the stream only.
              if (backup && attempt === 1) {
                const plan = await planGraph(signal);
                if (
                  !plan.graphResult.ok ||
                  (!emberFirst && isBarelyConnected(plan.graphResult.graph))
                )
                  throw new UnusableGraphError();
                return plan;
              }
              return null;
            },
          });
          const { explanation, graphResult } =
            earlyPlan ?? (await planGraph(generationAbortController.signal));
          if (!graphResult.ok) {
            audit = withFailure(audit, {
              failureStage: "graph_validating",
              validationError: graphResult.validationError,
            });
            queueTerminal({
              status: "error",
              session_id: audit.sessionId,
              error:
                "Graph generation remained invalid after retry attempts. Please retry generation.",
              error_code: "GRAPH_VALIDATION_FAILED",
              validation_error: graphResult.validationError,
              failure_stage: "graph_validating",
              cost_summary: audit.finalCost ?? audit.estimatedCost,
              latest_session_audit: audit,
            });
            return;
          }
          const validGraph = graphResult.graph;

          audit = withTimelineEvent(
            audit,
            "diagram_compiling",
            "Compiling Mermaid diagram...",
          );
          send({
            status: "diagram_compiling",
            session_id: audit.sessionId,
            message: "Compiling Mermaid diagram...",
            graph: validGraph,
            graph_attempts: audit.graphAttempts,
          });

          throwIfAborted(generationAbortController.signal);
          const diagramCompileStartedAt = performance.now();
          const diagram = compileDiagramGraph({
            graph: validGraph,
            username,
            repo,
            branch: githubData.defaultBranch,
            pathTypes: githubData.pathTypes,
          });
          recordTiming("diagram_compile", diagramCompileStartedAt);
          audit = withCompiledDiagram(audit, diagram);
          send({
            status: "diagram_compiling",
            session_id: audit.sessionId,
            message: "Compiled Mermaid diagram.",
            graph: validGraph,
            graph_attempts: audit.graphAttempts,
            diagram,
          });

          const finalCost = createFinalGenerationCostSummary({
            model,
            estimate,
            actualUsages: accounting.actualUsages,
            stageUsages: audit.stageUsages,
            hasCompleteMeasuredUsage: accounting.hasCompleteMeasuredUsage,
            graphAttemptCount: audit.graphAttempts.length,
          });
          throwIfAborted(generationAbortController.signal);
          audit = withFinalCost(audit, finalCost);
          audit = withSuccess(
            withTimelineEvent(
              audit,
              "complete",
              "Diagram generation complete.",
            ),
          );
          successfulDiagramState = {
            stargazerCount: githubData.stargazerCount,
            githubName: sameRepositoryName(username, repo, githubData.fullName),
            language: githubData.language ?? null,
            explanation,
            graph: validGraph,
            diagram,
          };

          queueTerminal({
            status: "complete",
            session_id: audit.sessionId,
            cost_summary: audit.finalCost ?? audit.estimatedCost,
            diagram,
            explanation,
            graph: validGraph,
            generated_at: audit.updatedAt,
          });
        } catch (error) {
          reading.abort("the run is over");
          if (error instanceof GenerationStoppedError) return;
          if (
            generationAbortController.signal.aborted &&
            abortCause === "client"
          ) {
            streamState.wasCancelled = true;
            return;
          }
          accounting.hasCompleteMeasuredUsage = false;
          const deadlineExceeded = abortCause === "deadline";
          const rawMessage = deadlineExceeded
            ? "Generation timed out. Please retry."
            : error instanceof Error
              ? error.message
              : "Streaming generation failed.";
          const normalized = deadlineExceeded
            ? { message: rawMessage, errorCode: "GENERATION_TIMEOUT" }
            : normalizeGenerationError({
                provider: audit.provider,
                apiKey,
                githubPat,
                message: rawMessage,
                error,
              });
          if (normalized.message !== rawMessage) {
            // The client and the persisted audit only ever see the normalized
            // message, so this is the one place the original survives.
            console.error(
              JSON.stringify({
                event: "generate.stream.error_redacted",
                session_id: audit.sessionId,
                error_code: normalized.errorCode,
                raw_error: rawMessage.slice(0, 500),
              }),
            );
          }
          audit = withFailure(audit, {
            failureStage: audit.stage || "started",
            validationError: normalized.message,
          });
          queueTerminal({
            status: "error",
            session_id: audit.sessionId,
            error: normalized.message,
            error_code: normalized.errorCode,
            failure_stage: audit.failureStage,
            validation_error: audit.validationError,
            cost_summary: audit.finalCost ?? audit.estimatedCost,
            latest_session_audit: audit,
          });
        } finally {
          const sendTerminal = async (
            terminalAudit: typeof audit,
            persistenceWarning?: string,
          ) => {
            clearInterval(heartbeat);
            const finalTerminalPayload = terminalPayload;
            if (!finalTerminalPayload || streamState.wasCancelled) {
              return false;
            }
            return send(
              {
                ...finalTerminalPayload,
                cost_summary:
                  terminalAudit.finalCost ?? terminalAudit.estimatedCost,
                latest_session_audit: toTerminalSessionAudit(terminalAudit),
                // For the visitor's own analytics: a repository name is only
                // reported once GitHub has confirmed it public.
                used_own_key: Boolean(apiKey),
                ...(repositoryVerified
                  ? { repository_visibility: storageVisibility }
                  : {}),
                ...(persistenceWarning
                  ? { persistence_warning: persistenceWarning }
                  : {}),
              },
              // Eligibility is checked again after backpressure clears because
              // a deadline can fire while this terminal is already queued.
              { allowDeadlineTerminal: true },
            );
          };

          try {
            audit = await finalizeGenerationStream({
              abortCause,
              accounting,
              apiKey,
              audit,
              githubStorageKey,
              postResponseTasks,
              quotaReservation: quota.reservation,
              rateLimitedClientIp,
              rateLimitedWindowStartSeconds,
              recordTiming,
              repo,
              repositoryVerified,
              sendTerminal,
              storageVisibility,
              streamState,
              successfulDiagramState,
              username,
            });
          } finally {
            clearInterval(heartbeat);
            stopCancellationPolling();
            request.signal.removeEventListener("abort", handleRequestAbort);
            deadlineSignal.removeEventListener("abort", handleDeadline);
            // Sent now, even when finalizing throws, so the dashboard never
            // shows the job running forever. Not queued with the post-response
            // tasks: when those outrun the platform's time after the response
            // (a busy browse-index lock), everything still waiting is cut.
            const finishedCost = audit.finalCost ?? audit.estimatedCost;
            void emitLiveEvent({
              kind: "diagram.finished",
              repo: liveLabel,
              outcome: streamState.wasCancelled
                ? "cancelled"
                : audit.status === "succeeded"
                  ? "complete"
                  : "error",
              errorCode: terminalErrorCode,
              ms: Math.round(performance.now() - invocationStartedAt),
              costUsd: finishedCost?.amountUsd ?? null,
              ...(liveStarted
                ? { job: { id: audit.sessionId, state: "end" as const } }
                : {}),
            });
            await closeStream();
          }

          logGenerationFinished({
            accounting,
            audit,
            fallback,
            freeTokens,
            freeTokensHoldSkipped,
            graphValidationCategoryCounts,
            invocationStartedAt,
            stageTimingsMs,
            storageVisibility,
            streamState,
            terminalErrorCode,
          });
        }
      };

      void run()
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({
              event: "generate.stream.unhandled_failure",
              session_id: sessionId,
              error: error instanceof Error ? error.message : "Unknown error",
            }),
          );
        })
        .finally(resolveGenerationDone);
    },
    pull() {
      notifyStreamPull();
    },
    cancel() {
      streamState.streamClosed = true;
      notifyStreamPull();
      abortGeneration("client");
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
      "X-Generation-Session-Id": sessionId,
    },
  });
}
