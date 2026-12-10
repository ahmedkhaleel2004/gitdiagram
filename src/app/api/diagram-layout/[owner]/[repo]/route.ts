import { after } from "next/server";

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
import { errorText, logEvent } from "~/server/log";
import { readPublicDiagramState } from "~/server/storage/public-diagram-state";

type Params = { params: Promise<{ owner: string; repo: string }> };

const miss = (status: number, reason: string) =>
  Response.json(
    { reason },
    // Never kept: the layout may be stored a few seconds from now.
    { status, headers: { "Cache-Control": "no-store" } },
  );

/**
 * A public diagram's stored layout (src/server/diagram-layout/), for the
 * repository page, which names it in its HTML:
 * `/api/diagram-layout/{owner}/{repo}?v={layout version}&h={diagram hash}`.
 * The answer is the same for everyone and never changes for one address
 * (a new diagram or new layout code is a new address), so it is kept for a
 * year. A miss says why, is logged, and asks for the layout to be worked
 * out when the page's diagram is the stored public one.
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
  let reason: string;
  try {
    const stored = await readStoredLayout(owner, repo, version);
    if (stored?.chartHash === chartHash)
      return Response.json(
        {
          version: stored.version,
          chartHash: stored.chartHash,
          layout: stored.layout,
        },
        {
          headers: {
            "Cache-Control": "public, max-age=31536000, immutable",
            // Keyed by layout version and diagram hash, so it never changes:
            // kept at every location (and in the global tier) for good.
            "CDN-Cache-Control": "public, max-age=31536000, immutable",
          },
        },
      );
    reason = stored ? "laid out for an older diagram" : "not laid out yet";
  } catch (error) {
    logEvent("error", "diagram_layout.read_failed", {
      repository,
      error: errorText(error),
    });
    return miss(503, "storage unavailable");
  }
  logEvent("info", "diagram_layout.miss", { repository, reason });
  // Work it out for the next visit, only for the diagram the public store
  // holds now (the hash must be its own): never for an address made up.
  after(async () => {
    const { state } = await readPublicDiagramState(owner, repo);
    if (!state?.diagram || diagramChartHash(state.diagram) !== chartHash)
      return;
    await requestDiagramLayout(owner, repo, reason);
  });
  return miss(404, reason);
}
