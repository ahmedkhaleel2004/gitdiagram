import { after } from "next/server";

import { cloudflareContext } from "~/server/cloudflare-context";
import { requestDiagramLayout } from "~/server/diagram-layout/request";
import {
  currentLayoutVersion,
  diagramChartHash,
  readStoredLayout,
} from "~/server/diagram-layout/store";
import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";
import { getClientIp } from "~/server/http/client-ip";
import { errorText, logEvent } from "~/server/log";
import { readPublicDiagramState } from "~/server/storage/public-diagram-state";

type Params = { params: Promise<{ owner: string; repo: string }> };

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

// A day at every location: long enough that nearly every visit is answered
// from the cache, short enough that a deleted diagram's layout (its owner
// asked) is gone from every cache by the next day. A browser keeps its own
// copy for good: it only ever saw it while the diagram was public.
const SHARED_SECONDS = 24 * 60 * 60;

const miss = (status: number, reason: string, retryAfter?: number) =>
  Response.json(
    { reason },
    // Never kept: the layout may be stored a few seconds from now.
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
      },
    },
  );

/**
 * Whether this address may cause another miss this minute (wrangler's
 * LIMIT_DIAGRAM_LAYOUT_MISS on the servers). A miss may ask a render
 * container to lay the diagram out. Without the binding (a local run) or
 * when the limiter fails, it lets the miss through and says so: the asks
 * themselves are still held to a budget (request.ts).
 */
async function missAllowed(request: Request, repository: string) {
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

/**
 * A public diagram's stored layout (src/server/diagram-layout/), for the
 * repository page, which names it in its HTML:
 * `/api/diagram-layout/{owner}/{repo}?v={layout version}&h={diagram hash}`.
 * Answered only while that diagram is the repository's public one (the
 * cached state the page itself reads), so a deleted diagram's layout is no
 * longer served once its pages are revalidated. The answer is the same for
 * everyone and never changes for one address (a new diagram or new layout
 * code is a new address); shared caches keep it a day (SHARED_SECONDS). A
 * miss says why, is logged, and asks for the layout to be worked out,
 * within a per-address limit.
 */
export async function GET(request: Request, { params }: Params) {
  const { owner, repo } = await params;
  const url = new URL(request.url);
  const version = url.searchParams.get("v") ?? "";
  const chartHash = url.searchParams.get("h") ?? "";
  if (
    !githubUsernameSchema.safeParse(owner).success ||
    !githubRepoSchema.safeParse(repo).success ||
    !/^[0-9a-f]{32}$/.test(chartHash)
  )
    return miss(400, "bad request");
  const repository = `${owner}/${repo}`.toLowerCase();
  // A page from another release: this server reads and lays out only its own.
  if (version !== currentLayoutVersion()) {
    logEvent("info", "diagram_layout.miss", {
      repository,
      reason: "other version",
    });
    return miss(404, "other version");
  }
  // Both at once: the cached public state (the page just read it) and the
  // stored layout.
  const [{ state, failed }, stored] = await Promise.all([
    readPublicDiagramState(owner, repo),
    readStoredLayout(owner, repo, version).then(
      (record) => ({ record }),
      (error: unknown) => ({ error }),
    ),
  ]);
  if (failed || "error" in stored) {
    logEvent("error", "diagram_layout.read_failed", {
      repository,
      error:
        "error" in stored
          ? errorText(stored.error)
          : "the public diagram could not be read",
    });
    return miss(503, "storage unavailable");
  }
  // Only the diagram the public store holds now (the hash must be its own):
  // never a deleted one, never an address made up.
  if (!state?.diagram || diagramChartHash(state.diagram) !== chartHash) {
    logEvent("info", "diagram_layout.miss", {
      repository,
      reason: "not the public diagram",
    });
    return miss(404, "not the public diagram");
  }
  const record = stored.record;
  if (record?.chartHash === chartHash)
    return Response.json(
      {
        version: record.version,
        chartHash: record.chartHash,
        layout: record.layout,
      },
      {
        headers: {
          "Cache-Control": "public, max-age=31536000, immutable",
          "CDN-Cache-Control": `public, max-age=${SHARED_SECONDS}`,
        },
      },
    );
  const reason = record ? "laid out for an older diagram" : "not laid out yet";
  if (!(await missAllowed(request, repository))) {
    logEvent("warn", "diagram_layout.miss_limited", { repository, reason });
    return miss(429, "too many misses from this address", 60);
  }
  logEvent("info", "diagram_layout.miss", { repository, reason });
  // Work it out for the next visit.
  after(async () => {
    await requestDiagramLayout(owner, repo, chartHash, reason);
  });
  return miss(404, reason);
}
