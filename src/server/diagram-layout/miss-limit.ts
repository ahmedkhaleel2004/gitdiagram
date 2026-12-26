import "server-only";

import { cloudflareContext } from "~/server/cloudflare-context";
import { getClientIp } from "~/server/http/client-ip";
import { errorText, logEvent } from "~/server/log";

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Whether this address may cause another layout miss this minute (wrangler's
 * LIMIT_DIAGRAM_LAYOUT_MISS on the servers): a miss may ask a render
 * container to lay the diagram out (the layout route, the browse preview).
 * Without the binding (a local run) or when the limiter fails, it lets the
 * miss through and says so: the asks themselves are still held to a budget
 * (request.ts).
 */
export async function layoutMissAllowed(
  request: Request,
  repository: string,
): Promise<boolean> {
  const limiter = cloudflareContext()?.env.LIMIT_DIAGRAM_LAYOUT_MISS as
    RateLimitBinding | undefined;
  if (!limiter) return true;
  try {
    const { success } = await limiter.limit({
      key: getClientIp(request) ?? "unknown",
    });
    return success;
  } catch (error) {
    logEvent("warn", "diagram_layout.miss_limiter_failed", {
      repository,
      error: errorText(error),
    });
    return true;
  }
}
