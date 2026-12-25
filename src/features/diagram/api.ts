import { migrateLegacyCredentialStorage } from "~/features/credentials/api";
import {
  backOnline,
  DiagramConnectionLostError,
  type GenerationRun,
  LOST_AFTER_MS,
  pause,
  watchConnection,
} from "~/features/diagram/connection";
import {
  diagramStateRequest,
  takeEarlyState,
} from "~/features/diagram/early-state";
import { readSSEStream } from "~/features/diagram/sse";
import type {
  DiagramStateResponse,
  DiagramStreamMessage,
  StreamGenerationParams,
} from "~/features/diagram/types";

interface StreamHandlers {
  /** Includes server keep-alives, even before the model sends text. */
  onActivity?: () => void;
  onMessage: (
    message: DiagramStreamMessage,
  ) => boolean | void | Promise<boolean | void>;
}

const GENERATE_BASE_PATH = "/api/generate";

/**
 * A generation request rejected before any SSE stream started (rate limit,
 * validation, session conflict, outage). Carries the server's own explanation
 * so consumers can surface it verbatim, plus the HTTP status and error code
 * for robust handling (e.g. offering the API-key CTA on a 429).
 */
export class DiagramStreamHttpError extends Error {
  readonly status: number;
  readonly errorCode?: string;

  constructor(message: string, status: number, errorCode?: string) {
    super(message);
    this.name = "DiagramStreamHttpError";
    this.status = status;
    this.errorCode = errorCode;
  }
}

export async function getDiagramState(
  username: string,
  repo: string,
): Promise<DiagramStateResponse> {
  await migrateLegacyCredentialStorage();

  const { url, init } = diagramStateRequest(username, repo);
  const ask = () => fetch(url, init);
  const early = takeEarlyState(username, repo);
  return readDiagramState(await (early ? early.catch(ask) : ask()));
}

async function readDiagramState(
  response: Response,
): Promise<DiagramStateResponse> {
  if (!response.ok) {
    throw new Error("Diagram state is temporarily unavailable.");
  }

  return (await response.json()) as DiagramStateResponse;
}

const LOOK_TIMEOUT_MS = 8_000;
/** A network that has just changed can refuse the first request on it. */
const LOOK_AGAIN_MS = 2_000;
/** The server stores a diagram right after sending it. */
const STORING_MS = 3_000;

/**
 * The end of `run`, read from the stored diagram, or null when that diagram is
 * not this run's (an older one can carry the note of a newer run's failure, so
 * the session alone does not say). Asked the way the page itself asks, so a
 * private diagram is found only with the visitor's own sign-in. Rejects when
 * the server could not be asked.
 */
async function findFinishedRun(
  { username, repo }: StreamGenerationParams,
  { sessionId }: GenerationRun,
): Promise<DiagramStreamMessage | null> {
  const { url, init } = diagramStateRequest(username, repo);
  const timeout = new AbortController();
  // Of no effect once the answer is in.
  setTimeout(() => timeout.abort(), LOOK_TIMEOUT_MS);
  const ask = async () =>
    readDiagramState(await fetch(url, { ...init, signal: timeout.signal }));
  const stored = await ask().catch(() => pause(LOOK_AGAIN_MS).then(ask));
  const audit = stored.latestSessionAudit;
  if (
    !stored.diagram ||
    audit?.sessionId !== sessionId ||
    audit.status !== "succeeded"
  )
    return null;
  return {
    status: "complete",
    session_id: sessionId,
    cost_summary: audit.finalCost ?? audit.estimatedCost,
    diagram: stored.diagram,
    explanation: stored.explanation ?? undefined,
    graph: stored.graph ?? undefined,
    generated_at: stored.lastSuccessfulAt ?? undefined,
    latest_session_audit: audit,
    repository_visibility: stored.visibility,
  };
}

function isTerminalMessage(message: DiagramStreamMessage): boolean {
  return (
    message.status === "complete" ||
    message.status === "error" ||
    Boolean(message.error)
  );
}

function sendGenerationCancellation({
  sessionId,
  cancelToken,
}: GenerationRun): void {
  void fetch(`${GENERATE_BASE_PATH}/cancel`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    credentials: "omit",
    body: JSON.stringify({
      session_id: sessionId,
      cancel_token: cancelToken,
    }),
    keepalive: true,
  }).catch(() => {
    // The stream's own deadline remains the fallback if this best-effort
    // cancellation notification cannot reach the server.
  });
}

/**
 * Runs one generation and hands over what the server says. A connection that
 * drops or goes silent ends in the run's stored diagram, handed over as its
 * last message, or in a {@link DiagramConnectionLostError}.
 */
export async function streamDiagramGeneration(
  params: StreamGenerationParams,
  handlers: StreamHandlers,
): Promise<void> {
  await migrateLegacyCredentialStorage();

  if (params.lostRun) {
    const finished = await findFinishedRun(params, params.lostRun).catch(() => {
      // Unknown: another run now could pay twice for one diagram.
      throw new DiagramConnectionLostError(params.lostRun!);
    });
    if (params.signal?.aborted) return;
    if (finished) {
      await handlers.onMessage(finished);
      return;
    }
    // The first cancellation may have been lost with the connection.
    sendGenerationCancellation(params.lostRun);
  }

  const run: GenerationRun = {
    sessionId: globalThis.crypto.randomUUID(),
    cancelToken: globalThis.crypto.randomUUID(),
  };
  let receivedTerminalEvent = false;
  let cancellationSent = false;
  const notifyCancellation = () => {
    if (receivedTerminalEvent || cancellationSent) {
      return;
    }
    cancellationSent = true;
    sendGenerationCancellation(run);
  };
  // Ends the reading, for the caller or for a lost connection.
  const reading = new AbortController();
  const handleAbort = () => {
    notifyCancellation();
    reading.abort(params.signal?.reason);
  };

  params.signal?.addEventListener("abort", handleAbort, { once: true });
  if (params.signal?.aborted) {
    handleAbort();
  }

  let silent = false;
  let drawn = false;
  let finished: DiagramStreamMessage | null = null;
  // The server's refusal, or a fault of the page's own.
  let connectionHeld = false;
  const connection = watchConnection({
    onLost: () => {
      silent = true;
      reading.abort();
    },
    // Back from sleep or offline: a run that ended meanwhile is shown now.
    // One that has not, or cannot be asked about, is left to `onLost`.
    onDoubt: () =>
      void findFinishedRun(params, run).then(
        (found) => {
          if (!found || receivedTerminalEvent) return;
          finished = found;
          reading.abort();
        },
        () => undefined,
      ),
  });

  try {
    try {
      const response = await fetch(`${GENERATE_BASE_PATH}/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        body: JSON.stringify({
          username: params.username,
          repo: params.repo,
          session_id: run.sessionId,
          cancel_token: run.cancelToken,
        }),
        signal: reading.signal,
      });
      connection.heard();

      if (!response.ok) {
        // Our own admission errors are JSON explaining exactly what went wrong
        // (a 429 says how long the wait is); the platform WAF returns HTML, so
        // fall back to a generic message when no error body can be parsed.
        const body = await response
          .json()
          .then((data) => data as DiagramStreamMessage)
          .catch(() => undefined);
        connectionHeld = true;
        throw new DiagramStreamHttpError(
          body?.error ??
            (response.status === 429
              ? "Too many generation requests. Please wait and try again."
              : "Failed to start streaming"),
          response.status,
          body?.error_code,
        );
      }

      if (!response.body) {
        connectionHeld = true;
        throw new Error("No reader available");
      }

      const outcome = await readSSEStream<DiagramStreamMessage>(
        response.body,
        async (message) => {
          receivedTerminalEvent =
            receivedTerminalEvent || isTerminalMessage(message);
          drawn = drawn || Boolean(message.diagram);
          let shouldContinue: boolean | void;
          try {
            shouldContinue = await handlers.onMessage(message);
          } catch (error) {
            connectionHeld = true;
            throw error;
          }
          // Stopping before the end: tell the server before the read is cut.
          if (shouldContinue === false && !receivedTerminalEvent) {
            notifyCancellation();
          }
          return shouldContinue;
        },
        () => {
          connection.heard();
          handlers.onActivity?.();
        },
      );
      if (outcome === "stopped" || receivedTerminalEvent) return;
    } catch (error) {
      if (connectionHeld || receivedTerminalEvent || params.signal?.aborted)
        throw error;
    } finally {
      connection.stop();
    }

    // The connection is gone: did the run finish all the same?
    if (!finished) {
      if (!silent) {
        await backOnline(LOST_AFTER_MS);
        if (drawn) await pause(STORING_MS);
      }
      if (!params.signal?.aborted)
        finished = await findFinishedRun(params, run).catch(() => null);
    }
    if (params.signal?.aborted) return;
    if (!finished) throw new DiagramConnectionLostError(run);
    receivedTerminalEvent = true;
    await handlers.onMessage(finished);
  } finally {
    if (!receivedTerminalEvent) {
      notifyCancellation();
    }
    params.signal?.removeEventListener("abort", handleAbort);
  }
}
