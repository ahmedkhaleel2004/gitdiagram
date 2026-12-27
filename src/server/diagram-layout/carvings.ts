import "server-only";

import { after } from "next/server";

import type { CompactCandidate } from "~/components/mermaid-diagram-carving";
import { cloudflareContext } from "~/server/cloudflare-context";
import { errorText, logEvent } from "~/server/log";
import {
  currentCarvingVersion,
  layoutsStoredLocally,
  writeStoredCarvings,
  type StoredLayoutRecord,
} from "./store";

/**
 * Keeps the carvings a repository page just worked out from the stored layout
 * `from`, so its next render reads them. After the response, and never
 * throws: a failure is logged, and the next render works them out again.
 *
 * Written only on Cloudflare (or to a local folder), as README pictures are:
 * a local run never writes to production's bucket. The branch preview writes
 * to its own (layoutBucket). One small read and one write per diagram and
 * carving version, spread over the pages' own renders.
 */
export function keepCarvings(
  owner: string,
  repo: string,
  from: StoredLayoutRecord,
  candidates: CompactCandidate[],
): void {
  const version = currentCarvingVersion();
  if (!version || !(cloudflareContext() || layoutsStoredLocally())) return;
  const repository = `${owner}/${repo}`.toLowerCase();
  const failed = (error: unknown) =>
    logEvent("warn", "diagram_layout.carvings_failed", {
      repository,
      error: errorText(error),
    });
  try {
    after(async () => {
      try {
        const outcome = await writeStoredCarvings(owner, repo, from, {
          version,
          candidates,
        });
        logEvent("info", "diagram_layout.carvings", { repository, outcome });
      } catch (error) {
        failed(error);
      }
    });
  } catch (error) {
    // No after() here: the page itself must not fail for this.
    failed(error);
  }
}
