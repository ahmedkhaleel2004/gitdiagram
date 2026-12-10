import "server-only";

import { cloudflareContext } from "~/server/cloudflare-context";
import { errorText, logEvent } from "~/server/log";
import { upstashCommand } from "~/server/storage/upstash";
import { currentLayoutVersion, layoutsStoredLocally } from "./store";

/*
 * Asks for a public diagram's layout to be worked out and stored: after a
 * new public diagram is saved, and when a repository page found none (the
 * layout route). The work runs on a render container, which has Chromium
 * (/api/internal/diagram-layout); this only asks, once per repository and
 * version in a while, so a busy page never asks twice at once.
 */

const DIAGRAM_LAYOUT_ROUTE = "/api/internal/diagram-layout";
// While one is asked for, another ask is pointless: a layout takes seconds.
const PENDING_SECONDS = 600;
// The container wakes (~5 s), starts Chromium and lays out: well inside this.
const REQUEST_TIMEOUT_MS = 28_000;

interface ServiceBinding {
  fetch(request: Request): Promise<Response>;
}

const askedHere = new Map<string, number>();

/** True the first time in PENDING_SECONDS this repository's layout is asked for. */
async function firstAsk(owner: string, repo: string): Promise<boolean> {
  const key = `diagram-layout:pending:v1:${currentLayoutVersion()}:${owner.toLowerCase()}/${repo.toLowerCase()}`;
  const now = Date.now();
  const last = askedHere.get(key);
  if (last && now - last < PENDING_SECONDS * 1000) return false;
  askedHere.set(key, now);
  if (askedHere.size > 5000) askedHere.clear();
  // Locally (layouts kept in a folder), nothing is written to production.
  if (layoutsStoredLocally()) return true;
  const set = await upstashCommand<string | null>([
    "SET",
    key,
    "1",
    "NX",
    "EX",
    PENDING_SECONDS,
  ]);
  return set === "OK";
}

/** Where the internal route is: the site itself, by its own Worker on Cloudflare. */
function origin(): string {
  const configured =
    process.env.DIAGRAM_LAYOUT_ORIGIN?.trim() ||
    process.env.SITE_ORIGIN?.trim();
  if (configured) return new URL(configured).origin;
  return `http://127.0.0.1:${process.env.PORT?.trim() || "3000"}`;
}

/**
 * Asks for the layout of `owner/repo`'s stored public diagram. Never throws:
 * every outcome is logged. Run it after the response (`after`).
 */
export async function requestDiagramLayout(
  owner: string,
  repo: string,
  reason: string,
): Promise<void> {
  const repository = `${owner}/${repo}`;
  // The branch preview has no render containers and must not mark live
  // Redis: it never asks (its layouts are laid out by hand).
  if (process.env.DIAGRAM_LAYOUT_ASK?.trim() === "off") {
    logEvent("info", "diagram_layout.ask_off", { repository, reason });
    return;
  }
  try {
    if (!(await firstAsk(owner, repo))) return;
  } catch (error) {
    // Without the shared mark every visit could wake a container: skip.
    logEvent("warn", "diagram_layout.ask_skipped", {
      repository,
      error: errorText(error),
    });
    return;
  }
  const startedAt = Date.now();
  try {
    const request = new Request(new URL(DIAGRAM_LAYOUT_ROUTE, origin()), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.CRON_SECRET?.trim() ?? ""}`,
        "Content-Type": "application/json",
      },
      // The render router spreads requests over the pool by this body.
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
    logEvent(response.ok ? "info" : "error", "diagram_layout.asked", {
      repository,
      reason,
      status: response.status,
      elapsed_ms: Date.now() - startedAt,
      body,
    });
  } catch (error) {
    logEvent("error", "diagram_layout.ask_failed", {
      repository,
      reason,
      elapsed_ms: Date.now() - startedAt,
      error: errorText(error),
    });
  }
}
