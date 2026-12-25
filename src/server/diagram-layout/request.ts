import "server-only";

import { cloudflareContext } from "~/server/cloudflare-context";
import { errorText, logEvent } from "~/server/log";
import { upstashCommand, upstashEval } from "~/server/storage/upstash";
import { currentLayoutVersion, layoutsStoredLocally } from "./store";

/*
 * Asks for a public diagram's layout to be worked out and stored: after a
 * new public diagram is saved, and when a repository page found none (the
 * layout route). The work runs on a render container, which has Chromium
 * (/api/internal/diagram-layout); this only asks, once per diagram (its
 * hash) and layout version in a while, so a busy page never asks twice at
 * once. One container lays them all out, and what it has no room for goes to
 * those that render paid films, so all asks together are held to
 * ASKS_PER_MINUTE: past it an ask is skipped (and logged), and a
 * later visit asks again.
 */

const DIAGRAM_LAYOUT_ROUTE = "/api/internal/diagram-layout";
// While one is asked for, another ask is pointless: a layout takes seconds.
const PENDING_SECONDS = 600;
// After an ask that failed for a passing reason (a busy or redeploying
// container, a timeout), the next may come this soon.
const RETRY_SECONDS = 60;
// Container asks per minute, from every server together.
const ASKS_PER_MINUTE = 30;
// The container wakes (~5 s), starts Chromium and lays out: well inside this.
const REQUEST_TIMEOUT_MS = 28_000;

interface ServiceBinding {
  fetch(request: Request): Promise<Response>;
}

/** This isolate's own marks: key → until when no ask is needed (ms). */
const askedHere = new Map<string, number>();

// KEYS: the diagram's pending mark, this minute's ask count. ARGV: the
// mark's lifetime, the asks allowed this minute. 1: asked for here;
// 0: already asked for; -1: over the budget (the mark is given back).
const CLAIM_SCRIPT = `
if not redis.call('SET', KEYS[1], '1', 'NX', 'EX', ARGV[1]) then return 0 end
local asked = redis.call('INCR', KEYS[2])
if asked == 1 then redis.call('EXPIRE', KEYS[2], 120) end
if asked > tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[1])
  return -1
end
return 1`;

type Claim = "claimed" | "pending" | "over budget";

function pendingKey(owner: string, repo: string, chartHash: string): string {
  return `diagram-layout:pending:v2:${currentLayoutVersion()}:${owner.toLowerCase()}/${repo.toLowerCase()}:${chartHash}`;
}

/** Whether this diagram's layout may be asked for now (and claims it). */
async function claim(key: string): Promise<Claim> {
  const now = Date.now();
  const until = askedHere.get(key);
  if (until && now < until) return "pending";
  if (askedHere.size > 5000) askedHere.clear();
  // Locally (layouts kept in a folder), nothing is written to production.
  if (layoutsStoredLocally()) {
    askedHere.set(key, now + PENDING_SECONDS * 1000);
    return "claimed";
  }
  const minute = Math.floor(now / 60_000);
  const answer = await upstashEval<number>({
    script: CLAIM_SCRIPT,
    keys: [key, `diagram-layout:asks:v1:${minute}`],
    args: [PENDING_SECONDS, ASKS_PER_MINUTE],
  });
  // Marked here only once Redis has answered: a failed read marks nothing.
  if (answer === 1) {
    askedHere.set(key, now + PENDING_SECONDS * 1000);
    return "claimed";
  }
  if (answer === 0) {
    // Another server asked; it may give the mark back early, so look again
    // after RETRY_SECONDS, not the whole pending time.
    askedHere.set(key, now + RETRY_SECONDS * 1000);
    return "pending";
  }
  return "over budget";
}

/**
 * After an ask that failed for a passing reason, the mark lasts only
 * RETRY_SECONDS more, so a later visit asks again (not ten minutes later).
 */
async function release(key: string, repository: string): Promise<void> {
  askedHere.delete(key);
  if (layoutsStoredLocally()) return;
  try {
    await upstashCommand<number>(["EXPIRE", key, RETRY_SECONDS]);
  } catch (error) {
    logEvent("warn", "diagram_layout.release_failed", {
      repository,
      error: errorText(error),
    });
  }
}

/**
 * Whether an answer settles the ask for now: laid out or kept (2xx), no
 * public diagram (404), refused by this release (422), a bad ask (400).
 * Anything else (401, 409 another version, 429, 5xx, a busy container)
 * passes, and the ask may come again soon.
 */
const settles = (status: number) =>
  (status >= 200 && status < 300) ||
  status === 400 ||
  status === 404 ||
  status === 422;

/** Where the internal route is: the site itself, by its own Worker on Cloudflare. */
function origin(): string {
  const configured =
    process.env.DIAGRAM_LAYOUT_ORIGIN?.trim() ||
    process.env.SITE_ORIGIN?.trim();
  if (configured) return new URL(configured).origin;
  return `http://127.0.0.1:${process.env.PORT?.trim() || "3000"}`;
}

export type LayoutAskOutcome =
  "off" | "pending" | "over budget" | "skipped" | "asked" | "failed";

/**
 * Asks for the layout of `owner/repo`'s stored public diagram, whose
 * Mermaid source hashes to `chartHash` (diagramChartHash). Never throws:
 * every outcome is logged. Run it after the response (`after`).
 */
export async function requestDiagramLayout(
  owner: string,
  repo: string,
  chartHash: string,
  reason: string,
): Promise<LayoutAskOutcome> {
  const repository = `${owner}/${repo}`;
  // The branch preview has no render containers and must not mark live
  // Redis: it never asks (its layouts are laid out by hand).
  if (process.env.DIAGRAM_LAYOUT_ASK?.trim() === "off") {
    logEvent("info", "diagram_layout.ask_off", { repository, reason });
    return "off";
  }
  const key = pendingKey(owner, repo, chartHash);
  let claimed: Claim;
  try {
    claimed = await claim(key);
  } catch (error) {
    // Without the shared mark every visit could wake a container: skip.
    logEvent("warn", "diagram_layout.ask_skipped", {
      repository,
      reason,
      error: errorText(error),
    });
    return "skipped";
  }
  if (claimed === "pending") return "pending";
  if (claimed === "over budget") {
    logEvent("warn", "diagram_layout.ask_over_budget", {
      repository,
      reason,
      asks_per_minute: ASKS_PER_MINUTE,
    });
    return "over budget";
  }
  const startedAt = Date.now();
  try {
    const request = new Request(new URL(DIAGRAM_LAYOUT_ROUTE, origin()), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.CRON_SECRET?.trim() ?? ""}`,
        "Content-Type": "application/json",
      },
      // When the layout container is busy, the render router picks one of the
      // film pool's by this body.
      body: JSON.stringify({
        username: owner,
        repo,
        format: "layout",
        version: currentLayoutVersion(),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const self = cloudflareContext()?.env.WORKER_SELF_REFERENCE as
      ServiceBinding | undefined;
    const response = await (self ? self.fetch(request) : fetch(request));
    const body = (await response.text()).slice(0, 300);
    const settled = settles(response.status);
    logEvent(response.ok ? "info" : "error", "diagram_layout.asked", {
      repository,
      reason,
      status: response.status,
      elapsed_ms: Date.now() - startedAt,
      body,
      ...(settled ? {} : { retry_after_s: RETRY_SECONDS }),
    });
    if (!settled) {
      await release(key, repository);
      return "failed";
    }
    return "asked";
  } catch (error) {
    logEvent("error", "diagram_layout.ask_failed", {
      repository,
      reason,
      elapsed_ms: Date.now() - startedAt,
      error: errorText(error),
      retry_after_s: RETRY_SECONDS,
    });
    await release(key, repository);
    return "failed";
  }
}
