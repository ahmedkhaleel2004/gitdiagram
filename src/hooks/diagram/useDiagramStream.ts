import { useCallback, useEffect, useRef, useState } from "react";

import { streamDiagramGeneration } from "~/features/diagram/api";
import { publicCopyAt } from "~/features/diagram/public-copy";
import {
  DiagramConnectionLostError,
  type GenerationRun,
} from "~/features/diagram/connection";
import type {
  DiagramStreamMessage,
  DiagramStreamState,
  RepositoryVisibility,
} from "~/features/diagram/types";

/** How one generation run ended, for the caller's analytics. */
export type GenerationOutcome =
  | {
      status: "complete" | "error";
      errorCode?: string;
      failureStage?: string;
      usedOwnKey?: boolean;
      visibility?: RepositoryVisibility;
    }
  | { status: "aborted" };

interface StreamBuffers {
  explanation: string;
  /** The finished drawing is here: the server sends it before saving it. */
  drawn?: boolean;
  outcome?: GenerationOutcome;
}

// Tells the chunk-reload guard (src/lib/chunk-reload.ts) not to reload the
// page, which would cancel the run.
function markGenerating(active: boolean) {
  if (typeof document === "undefined") return;
  document.documentElement.toggleAttribute("data-generating", active);
}

function toOutcome(
  status: "complete" | "error",
  message: DiagramStreamMessage,
): GenerationOutcome {
  return {
    status,
    errorCode: message.error_code,
    failureStage: message.failure_stage,
    usedOwnKey: message.used_own_key,
    visibility: message.repository_visibility,
  };
}

interface UseDiagramStreamOptions {
  username: string;
  repo: string;
  initialState?: DiagramStreamState;
  onComplete: (generatedAt?: string) => void;
}

export function useDiagramStream({
  username,
  repo,
  initialState,
  onComplete,
}: UseDiagramStreamOptions) {
  const [state, setState] = useState<DiagramStreamState>(
    initialState ?? { status: "idle" },
  );
  const activeGenerationRef = useRef<AbortController | null>(null);
  const explanationFrameRef = useRef<number | null>(null);
  const pendingExplanationRef = useRef<{
    explanation: string;
    message: DiagramStreamMessage;
  } | null>(null);

  // The last run whose connection was lost, which every new try looks for
  // first: also a second tap, or one after stopping that look. Forgotten once
  // the server has begun another run or a diagram is there, since a later
  // Regenerate must make a new one.
  const lostRunRef = useRef<GenerationRun | null>(null);
  useEffect(() => {
    if (state.status === "complete") lostRunRef.current = null;
  }, [state.status]);

  const flushPendingExplanation = useCallback(() => {
    if (explanationFrameRef.current !== null) {
      cancelAnimationFrame(explanationFrameRef.current);
      explanationFrameRef.current = null;
    }

    const pending = pendingExplanationRef.current;
    pendingExplanationRef.current = null;
    if (!pending) return;

    setState((prev) => ({
      ...prev,
      status: "explanation_chunk",
      costSummary: pending.message.cost_summary ?? prev.costSummary,
      explanation: pending.explanation,
    }));
  }, []);

  const scheduleExplanationUpdate = useCallback(
    (explanation: string, message: DiagramStreamMessage) => {
      pendingExplanationRef.current = { explanation, message };
      if (explanationFrameRef.current !== null) return;

      explanationFrameRef.current = requestAnimationFrame(() => {
        explanationFrameRef.current = null;
        flushPendingExplanation();
      });
    },
    [flushPendingExplanation],
  );

  /** Ends the run there is, if any, and forgets its words not shown yet. */
  const stopRun = useCallback(() => {
    activeGenerationRef.current?.abort();
    activeGenerationRef.current = null;
    markGenerating(false);
    if (explanationFrameRef.current !== null) {
      cancelAnimationFrame(explanationFrameRef.current);
      explanationFrameRef.current = null;
    }
    pendingExplanationRef.current = null;
  }, []);
  useEffect(() => stopRun, [stopRun]);

  const handleStreamMessage = useCallback(
    (data: DiagramStreamMessage, buffers: StreamBuffers) => {
      if (data.error || data.status === "error") {
        buffers.outcome = toOutcome("error", data);
        flushPendingExplanation();
        setState((prev) => ({
          ...prev,
          status: "error",
          costSummary: data.cost_summary,
          error: data.error,
          errorCode: data.error_code,
          failureStage: data.failure_stage,
          latestSessionAudit: data.latest_session_audit,
        }));
        return false;
      }

      switch (data.status) {
        case "started":
        case "explanation_sent":
        case "explanation":
        case "graph_sent":
        case "graph":
        case "graph_retry":
        case "graph_validating":
        case "diagram_compiling":
          flushPendingExplanation();
          if (data.explanation !== undefined)
            buffers.explanation = data.explanation;
          if (data.diagram) buffers.drawn = true;
          setState((prev) => ({
            ...prev,
            status: data.status,
            explanation: data.explanation ?? prev.explanation,
            sourceFileCount: data.source_file_count ?? prev.sourceFileCount,
            costSummary: data.cost_summary ?? prev.costSummary,
            notice: data.notice ?? prev.notice,
            // A backup model starts over, so the first one's graph goes.
            graph: data.graph ?? (data.notice ? undefined : prev.graph),
            diagram: data.diagram ?? prev.diagram,
            failureStage: data.failure_stage ?? prev.failureStage,
          }));
          break;
        case "explanation_chunk":
          if (data.chunk) {
            buffers.explanation += data.chunk;
            scheduleExplanationUpdate(buffers.explanation, data);
          }
          break;
        case "complete": {
          buffers.outcome = toOutcome("complete", data);
          flushPendingExplanation();
          const explanation = data.explanation ?? buffers.explanation;
          const diagram = data.diagram ?? "";
          setState((prev) => ({
            status: "complete",
            startedAt: prev.startedAt,
            lastActivityAt: prev.lastActivityAt,
            sourceFileCount: prev.sourceFileCount,
            costSummary: data.cost_summary,
            explanation,
            diagram,
            graph: data.graph,
            latestSessionAudit: data.latest_session_audit,
            persistenceWarning: data.persistence_warning,
            // The server sends this message after storing the diagram.
            publicCopyAt: publicCopyAt({
              visibility: data.repository_visibility,
              storedAt: data.generated_at,
              persistenceWarning: data.persistence_warning,
            }),
          }));
          onComplete(data.generated_at);
          return false;
        }
      }

      return true;
    },
    [flushPendingExplanation, onComplete, scheduleExplanationUpdate],
  );

  const handleConnectionLost = useCallback(
    (run: GenerationRun, buffers: StreamBuffers) => {
      flushPendingExplanation();
      if (buffers.drawn) {
        buffers.outcome = { status: "complete" };
        setState((prev) => ({
          ...prev,
          status: "complete",
          saveUnconfirmed: true,
          persistenceWarning:
            "We lost the connection while it was being saved. If it’s gone when you come back, generate it again.",
        }));
        onComplete(new Date().toISOString());
        return;
      }
      lostRunRef.current = run;
      buffers.outcome = {
        status: "error",
        errorCode: "CONNECTION_LOST",
        failureStage: "stream",
      };
      setState((prev) => ({
        ...prev,
        status: "error",
        errorCode: "CONNECTION_LOST",
        error:
          "We lost the connection before your diagram was ready. Please try again.",
      }));
    },
    [flushPendingExplanation, onComplete],
  );

  const runGeneration = useCallback(async (): Promise<GenerationOutcome> => {
    const lostRun = lostRunRef.current ?? undefined;
    stopRun();
    const abortController = new AbortController();
    activeGenerationRef.current = abortController;
    markGenerating(true);
    setState({
      status: "started",
      startedAt: Date.now(),
    });
    const buffers: StreamBuffers = {
      explanation: "",
    };
    let lastActivityUpdate = 0;

    try {
      await streamDiagramGeneration(
        {
          username,
          repo,
          signal: abortController.signal,
          lostRun,
        },
        {
          onActivity: () => {
            if (activeGenerationRef.current !== abortController) return;
            lostRunRef.current = null;
            const now = Date.now();
            if (now - lastActivityUpdate < 1000) return;
            lastActivityUpdate = now;
            setState((prev) => ({ ...prev, lastActivityAt: now }));
          },
          onMessage: (message) =>
            activeGenerationRef.current === abortController
              ? handleStreamMessage(message, buffers)
              : false,
        },
      );
    } catch (error) {
      if (!abortController.signal.aborted) {
        if (!(error instanceof DiagramConnectionLostError)) throw error;
        handleConnectionLost(error.run, buffers);
      }
    } finally {
      if (activeGenerationRef.current === abortController) {
        activeGenerationRef.current = null;
        markGenerating(false);
      }
    }
    return abortController.signal.aborted || !buffers.outcome
      ? { status: "aborted" }
      : buffers.outcome;
  }, [handleConnectionLost, handleStreamMessage, repo, stopRun, username]);

  const cancelGeneration = useCallback(() => {
    stopRun();
    setState((prev) => ({
      ...prev,
      status: "error",
      errorCode: "GENERATION_CANCELLED",
      error:
        "You stopped this generation. You can start again whenever you’re ready.",
    }));
  }, [stopRun]);

  return {
    state,
    runGeneration,
    cancelGeneration,
    setState,
  };
}
