import { randomUUID, timingSafeEqual } from "node:crypto";

import {
  registerActiveGeneration,
  unregisterActiveGeneration,
} from "./cancellation";
import {
  consumeGenerationInfrastructureRateLimit,
  consumeGenerationRateLimit,
  getGenerationInfrastructureRateLimitMessage,
  getGenerationRateLimitMessage,
  refundGenerationInfrastructureRateLimit,
  refundGenerationRateLimit,
} from "./rate-limit";
import { parseGenerateRequest } from "./types";
import { getClientIp } from "~/server/http/client-ip";
import { resolveRequestCredentials } from "~/server/http/request-credentials";
import { createUpstashEvalBatch } from "~/server/storage/upstash";

interface AdmittedGenerationRequest {
  username: string;
  repo: string;
  apiKey?: string;
  githubPat?: string;
  githubStorageKey?: string;
  sessionId: string;
  cancelToken?: string;
  cancellationRegistered: boolean;
  /**
   * The bucket a rate-limit slot was charged to, or null when this caller is
   * not throttled (they brought their own key, or the IP was unattributable).
   * The route needs it to refund a run that ended before the repository was
   * ever verified.
   */
  rateLimitedClientIp: string | null;
  /**
   * The fixed window the slot above was charged to. A refund that outlives the
   * window must expire with it rather than credit the next window's counter.
   */
  rateLimitedWindowStartSeconds: number;
}

/**
 * The operator's own back-fill runs (regenerating old pages of popular
 * repositories, one at a time) carry CRON_SECRET as a bearer token. They are
 * paced and capped on the operator's side, so they skip the per-address
 * limits that would otherwise make two such runs from one machine share
 * eight generations an hour. Everything else about the run is unchanged.
 */
function isOperatorBackfillRequest(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

type GenerationRequestAdmission =
  | { admitted: true; value: AdmittedGenerationRequest }
  | { admitted: false; response: Response };

function jsonError(
  body: { error: string; errorCode: string },
  init: { status: number; retryAfterSeconds?: number },
): Response {
  return Response.json(
    {
      ok: false,
      error: body.error,
      error_code: body.errorCode,
    },
    {
      status: init.status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(init.retryAfterSeconds
          ? { "Retry-After": String(init.retryAfterSeconds) }
          : {}),
      },
    },
  );
}

export async function admitGenerationRequest(
  request: Request,
): Promise<GenerationRequestAdmission> {
  const parsed = await parseGenerateRequest(request);
  if (!parsed.success) {
    return {
      admitted: false,
      response: jsonError(
        {
          error: parsed.error,
          errorCode: parsed.errorCode,
        },
        { status: parsed.status },
      ),
    };
  }

  const {
    username,
    repo,
    session_id: requestedSessionId,
    cancel_token: cancelToken,
  } = parsed.data;
  const { apiKey, githubPat, githubStorageKey } =
    await resolveRequestCredentials(request, {
      apiKey: parsed.data.api_key,
      githubPat: parsed.data.github_pat,
    });
  const operatorBackfill = isOperatorBackfillRequest(request);
  // An operator run is charged to no address bucket (null is never counted).
  const clientIp = operatorBackfill ? null : getClientIp(request);
  const sessionId = requestedSessionId ?? randomUUID();

  // This runs near the visitor and the store is in Virginia, about 250 ms away
  // for many, so the limits and the registration are asked for in one trip and
  // judged afterwards. The store runs them in this order, each on its own: one
  // that fails or refuses does not stop the others.
  const admission = createUpstashEvalBatch();
  const asked = Promise.all([
    consumeGenerationInfrastructureRateLimit({
      clientIp,
      evaluate: admission.evaluate,
    }),
    apiKey?.trim()
      ? null
      : consumeGenerationRateLimit({ clientIp, evaluate: admission.evaluate }),
    requestedSessionId && cancelToken
      ? registerActiveGeneration(
          sessionId,
          cancelToken,
          admission.evaluate,
        ).then(
          (registered) => (registered ? "registered" : "conflict"),
          () => "unavailable" as const,
        )
      : null,
  ]);
  await admission.send();
  const [infrastructureRateLimit, rateLimit, registration] = await asked;

  /**
   * Gives back what a refused request took, in one trip. The limit that
   * refused it keeps its count. What went unanswered is left alone: it may
   * never have run, and giving it back would credit a slot nobody paid for.
   */
  const undoAdmission = async (refusedBy?: "infrastructure" | "generation") => {
    const undo = createUpstashEvalBatch();
    const undone = Promise.all([
      refundGenerationInfrastructureRateLimit({
        clientIp:
          infrastructureRateLimit.consumed && refusedBy !== "infrastructure"
            ? clientIp
            : null,
        windowStartSeconds: infrastructureRateLimit.windowStartSeconds,
        evaluate: undo.evaluate,
      }),
      rateLimit &&
        refundGenerationRateLimit({
          clientIp:
            rateLimit.consumed && refusedBy !== "generation" ? clientIp : null,
          windowStartSeconds: rateLimit.windowStartSeconds,
          evaluate: undo.evaluate,
        }),
      // Never on a conflict: the registration is then a running generation's.
      registration === "registered" && cancelToken
        ? unregisterActiveGeneration(
            sessionId,
            cancelToken,
            undo.evaluate,
          ).catch(() => {
            console.warn(
              JSON.stringify({
                event: "generate.cancellation.cleanup_failed",
                session_id: sessionId,
                error: "Active cancellation registration cleanup failed.",
              }),
            );
          })
        : null,
    ]);
    await undo.send();
    await undone;
  };

  if (!infrastructureRateLimit.allowed) {
    await undoAdmission("infrastructure");
    return {
      admitted: false,
      response: jsonError(
        {
          error: getGenerationInfrastructureRateLimitMessage(
            infrastructureRateLimit.retryAfterSeconds,
          ),
          errorCode: "RATE_LIMITED",
        },
        {
          status: 429,
          retryAfterSeconds: infrastructureRateLimit.retryAfterSeconds,
        },
      ),
    };
  }

  if (rateLimit && !rateLimit.allowed) {
    await undoAdmission("generation");
    return {
      admitted: false,
      response: jsonError(
        {
          error: getGenerationRateLimitMessage(rateLimit.retryAfterSeconds),
          errorCode: "RATE_LIMITED",
        },
        {
          status: 429,
          retryAfterSeconds: rateLimit.retryAfterSeconds,
        },
      ),
    };
  }

  if (registration === "unavailable") {
    console.error(
      JSON.stringify({
        event: "generate.cancellation.registration_failed",
        session_id: sessionId,
        error: "Cancellation registration is temporarily unavailable.",
      }),
    );
    await undoAdmission();
    return {
      admitted: false,
      response: jsonError(
        {
          error: "Generation is temporarily unavailable. Please retry.",
          errorCode: "CANCELLATION_UNAVAILABLE",
        },
        { status: 503 },
      ),
    };
  }

  if (registration === "conflict") {
    await undoAdmission();
    return {
      admitted: false,
      response: jsonError(
        {
          error: "Generation session already exists. Please retry.",
          errorCode: "SESSION_CONFLICT",
        },
        { status: 409 },
      ),
    };
  }

  return {
    admitted: true,
    value: {
      username,
      repo,
      apiKey,
      githubPat,
      githubStorageKey,
      sessionId,
      cancelToken,
      cancellationRegistered: registration === "registered",
      rateLimitedClientIp: rateLimit?.consumed ? clientIp : null,
      rateLimitedWindowStartSeconds: rateLimit
        ? rateLimit.windowStartSeconds
        : 0,
    },
  };
}
