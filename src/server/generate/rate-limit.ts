import { networkOf } from "~/lib/network";
import { upstashEval, type UpstashEval } from "~/server/storage/upstash";

const DEFAULT_MAX_GENERATIONS = 8;
const DEFAULT_WINDOW_SECONDS = 60 * 60;
const DEFAULT_MAX_INFRASTRUCTURE_REQUESTS = 60;

const GENERATION_RATE_LIMIT_SCRIPT = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local windowRemaining = tonumber(ARGV[2])

local count = redis.call("INCR", key)
if count == 1 then
  redis.call("EXPIRE", key, windowRemaining)
end

local ttl = redis.call("TTL", key)
if ttl < 0 then
  -- A key without a TTL would linger (and throttle) forever, so re-arm it.
  redis.call("EXPIRE", key, windowRemaining)
  ttl = windowRemaining
end

if count > limit then
  return {0, ttl}
end

return {1, ttl}
`;

export function readEnvInt(name: string, fallback: number): number {
  const value = process.env[name]?.trim();
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getGenerationRateLimitMax(): number {
  return readEnvInt("GENERATION_RATE_LIMIT_MAX", DEFAULT_MAX_GENERATIONS);
}

export function getGenerationRateLimitWindowSeconds(): number {
  return readEnvInt(
    "GENERATION_RATE_LIMIT_WINDOW_SECONDS",
    DEFAULT_WINDOW_SECONDS,
  );
}

export function getGenerationInfrastructureRateLimitMax(): number {
  return readEnvInt(
    "GENERATION_INFRASTRUCTURE_RATE_LIMIT_MAX",
    DEFAULT_MAX_INFRASTRUCTURE_REQUESTS,
  );
}

function getGenerationInfrastructureRateLimitWindowSeconds(): number {
  return readEnvInt(
    "GENERATION_INFRASTRUCTURE_RATE_LIMIT_WINDOW_SECONDS",
    DEFAULT_WINDOW_SECONDS,
  );
}

const GENERATION_RATE_LIMIT_REFUND_SCRIPT = `
local key = KEYS[1]
local count = tonumber(redis.call("GET", key))
if not count or count <= 0 then
  return 0
end

-- DECR leaves the TTL alone, so the window still closes on its original clock.
-- The key is stamped with the window it was consumed in, so once that window's
-- key expires this refund is a harmless no-op instead of a decrement against
-- the next window's counter.
redis.call("DECR", key)
return 1
`;

/**
 * Fixed windows are aligned to the epoch so the window a slot was consumed in
 * is identified purely by its start timestamp, which is stamped into the Redis
 * key. A refund that outlives the window then targets a key that no longer
 * exists rather than the successor window's counter.
 */
function getCurrentRateLimitWindow(windowSeconds: number): {
  windowStartSeconds: number;
  remainingSeconds: number;
} {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const windowStartSeconds = nowSeconds - (nowSeconds % windowSeconds);
  return {
    windowStartSeconds,
    remainingSeconds: windowStartSeconds + windowSeconds - nowSeconds,
  };
}

/**
 * The limiter's bucket for an address: an IPv6 address's /64, IPv4 (and
 * IPv4-mapped) addresses whole. See networkOf.
 */
export function toRateLimitBucket(clientIp: string): string {
  return networkOf(clientIp);
}

export function buildGenerationRateLimitKey(
  clientIp: string,
  windowStartSeconds: number,
): string {
  return `ratelimit:v2:generate:${encodeURIComponent(toRateLimitBucket(clientIp))}:${windowStartSeconds}`;
}

export function buildGenerationInfrastructureRateLimitKey(
  clientIp: string,
  windowStartSeconds: number,
): string {
  return `ratelimit:v2:generate-infrastructure:${encodeURIComponent(toRateLimitBucket(clientIp))}:${windowStartSeconds}`;
}

export function getGenerationRateLimitMessage(
  retryAfterSeconds: number,
): string {
  const minutes = Math.max(Math.ceil(retryAfterSeconds / 60), 1);
  return `Too many free generations from this network. I'm a solo student engineer running this free and open source, so please try again in about ${minutes} minute${minutes === 1 ? "" : "s"} or use your own API key.`;
}

export function getGenerationInfrastructureRateLimitMessage(
  retryAfterSeconds: number,
): string {
  const minutes = Math.max(Math.ceil(retryAfterSeconds / 60), 1);
  return `Too many repository analysis requests from this network. Please try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

export interface GenerationRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  consumed: boolean;
  /**
   * The window the slot was consumed in. A refund must be issued against this
   * exact window, never against whichever window happens to be current when the
   * refund runs.
   */
  windowStartSeconds: number;
}

export async function consumeRateLimit(params: {
  clientIp: string | null;
  buildKey: (clientIp: string, windowStartSeconds: number) => string;
  max: number;
  windowSeconds: number;
  unavailableEvent: string;
  /** Asks in a batch with other commands. On its own trip when left out. */
  evaluate?: UpstashEval;
}): Promise<GenerationRateLimitResult> {
  const { windowStartSeconds, remainingSeconds } = getCurrentRateLimitWindow(
    params.windowSeconds,
  );

  if (!params.clientIp) {
    return {
      allowed: true,
      retryAfterSeconds: 0,
      consumed: false,
      windowStartSeconds,
    };
  }

  try {
    const result = await (params.evaluate ?? upstashEval)<[number, number]>({
      script: GENERATION_RATE_LIMIT_SCRIPT,
      keys: [params.buildKey(params.clientIp, windowStartSeconds)],
      args: [params.max, remainingSeconds],
    });

    return {
      allowed: result[0] === 1,
      retryAfterSeconds: result[1] > 0 ? result[1] : remainingSeconds,
      consumed: true,
      windowStartSeconds,
    };
  } catch {
    console.warn(
      JSON.stringify({
        event: params.unavailableEvent,
        error: "Rate limit check failed; allowing the request.",
      }),
    );
    return {
      allowed: true,
      retryAfterSeconds: 0,
      consumed: false,
      windowStartSeconds,
    };
  }
}

/**
 * Fixed-window per-IP limiter for generations billed to the server's own key.
 * BYOK callers skip this spend limiter, but never the separate infrastructure
 * limiter below.
 */
export function consumeGenerationRateLimit(params: {
  clientIp: string | null;
  evaluate?: UpstashEval;
}): Promise<GenerationRateLimitResult> {
  return consumeRateLimit({
    ...params,
    buildKey: buildGenerationRateLimitKey,
    max: getGenerationRateLimitMax(),
    windowSeconds: getGenerationRateLimitWindowSeconds(),
    unavailableEvent: "generate.rate_limit.unavailable",
  });
}

/**
 * Bounds GitHub API, repository parsing, and session-registration work for all
 * callers, including callers presenting an arbitrary or invalid model key.
 */
export function consumeGenerationInfrastructureRateLimit(params: {
  clientIp: string | null;
  evaluate?: UpstashEval;
}): Promise<GenerationRateLimitResult> {
  return consumeRateLimit({
    ...params,
    buildKey: buildGenerationInfrastructureRateLimitKey,
    max: getGenerationInfrastructureRateLimitMax(),
    windowSeconds: getGenerationInfrastructureRateLimitWindowSeconds(),
    unavailableEvent: "generate.infrastructure_rate_limit.unavailable",
  });
}

async function refundRateLimit(params: {
  clientIp: string | null;
  windowStartSeconds: number;
  buildKey: (clientIp: string, windowStartSeconds: number) => string;
  failureEvent: string;
  evaluate?: UpstashEval;
}): Promise<void> {
  if (!params.clientIp) {
    return;
  }

  try {
    await (params.evaluate ?? upstashEval)<number>({
      script: GENERATION_RATE_LIMIT_REFUND_SCRIPT,
      keys: [params.buildKey(params.clientIp, params.windowStartSeconds)],
      args: [],
    });
  } catch {
    console.warn(
      JSON.stringify({
        event: params.failureEvent,
        error: "Rate limit refund failed; the slot stays consumed.",
      }),
    );
  }
}

/**
 * Returns a consumed slot when the request is rejected before any billable work
 * starts. The limits are taken in the same trip as the cancellation
 * registration, so a caller who is turned away by the other limit, a session
 * conflict or an unavailable Redis must not lose quota they never spent.
 */
export async function refundGenerationRateLimit(params: {
  clientIp: string | null;
  windowStartSeconds: number;
  evaluate?: UpstashEval;
}): Promise<void> {
  return refundRateLimit({
    ...params,
    buildKey: buildGenerationRateLimitKey,
    failureEvent: "generate.rate_limit.refund_failed",
  });
}

export async function refundGenerationInfrastructureRateLimit(params: {
  clientIp: string | null;
  windowStartSeconds: number;
  evaluate?: UpstashEval;
}): Promise<void> {
  return refundRateLimit({
    ...params,
    buildKey: buildGenerationInfrastructureRateLimitKey,
    failureEvent: "generate.infrastructure_rate_limit.refund_failed",
  });
}
