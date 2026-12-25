import { z } from "zod";

import { prepareFirstDrawing } from "~/features/diagram/first-drawing";
import {
  computeDiagramLayout,
  DiagramLayoutError,
  LAYOUT_BUSY_HEADER,
} from "~/server/diagram-layout/compute";
import {
  currentCarvingVersion,
  currentLayoutVersion,
  diagramChartHash,
  readStoredLayout,
  writeStoredLayout,
} from "~/server/diagram-layout/store";
import { trackWork } from "~/server/drain";
import { internalOrigin } from "~/server/explainer/render-origin";
import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";
import { errorText, logEvent } from "~/server/log";
import { getPublicDiagramArtifact } from "~/server/storage/artifact-store";
import { refreshLayoutPages } from "~/server/storage/repo-page-refresh";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bodySchema = z.object({
  username: githubUsernameSchema,
  repo: githubRepoSchema,
  /** The layout version the asker reads; another is not laid out. */
  version: z.string().max(64).optional(),
});

const answer = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Lays a public diagram out and stores the layout next to it
 * (src/server/diagram-layout/). Runs on a render container, which has
 * Chromium (the site's Worker hands this route to one); asked for with
 * CRON_SECRET by requestDiagramLayout and the backfill script. The diagram
 * is always the one in the public store: nothing a caller sends is laid out.
 * 503 with LAYOUT_BUSY_HEADER: this instance is busy (try another, or later); 422: the diagram is refused (it
 * does not check out, or takes too long); 409: another layout version.
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`)
    return answer(401, { ok: false, error: "Unauthorized." });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return answer(400, { ok: false, error: "Invalid username or repo." });
  const { username, repo } = parsed.data;
  // A container still on another release (a deploy rolling out) would store
  // a layout nobody reads.
  if (parsed.data.version && parsed.data.version !== currentLayoutVersion())
    return answer(409, {
      ok: false,
      reason: `this instance lays out version ${currentLayoutVersion()}`,
    });
  const repository = `${username}/${repo}`.toLowerCase();
  const startedAt = Date.now();
  try {
    const artifact = await getPublicDiagramArtifact(username, repo);
    if (!artifact?.diagram || artifact.visibility !== "public")
      return answer(404, { ok: false, reason: "no public diagram" });
    const chartHash = diagramChartHash(artifact.diagram);
    const version = currentLayoutVersion();
    const kept = await readStoredLayout(username, repo, version);
    if (kept?.chartHash === chartHash)
      return answer(200, { ok: true, status: "kept", version, chartHash });
    const { layout, text } = await trackWork(
      computeDiagramLayout(artifact.diagram, internalOrigin(request)),
    );
    // Weighed here once, as the page would, so no visitor waits for it.
    const first = prepareFirstDrawing({ layout, text }, artifact.diagram);
    if (!first.drawing)
      logEvent("warn", "diagram_layout.first_drawing_failed", {
        repository,
        reason: first.problem,
      });
    await writeStoredLayout(username, repo, {
      version,
      chartHash,
      layout,
      text,
      ...(first.drawing
        ? {
            carvings: {
              version: currentCarvingVersion(),
              candidates: first.drawing.candidates,
            },
          }
        : {}),
      laidOutAt: new Date().toISOString(),
    });
    // The page and share card may have been cached before this layout existed.
    await refreshLayoutPages(username, repo);
    const elapsed = Date.now() - startedAt;
    logEvent("info", "diagram_layout.stored", {
      repository,
      version,
      parts: layout.nodes.length,
      elapsed_ms: elapsed,
    });
    return answer(200, {
      ok: true,
      status: "laid out",
      version,
      chartHash,
      parts: layout.nodes.length,
      elapsed_ms: elapsed,
    });
  } catch (error) {
    // Busy (a full queue, a film rendering here): the asker tries later.
    // Refused: this diagram cannot be laid out by this release.
    if (error instanceof DiagramLayoutError) {
      logEvent(
        error.kind === "busy" ? "info" : "warn",
        `diagram_layout.${error.kind}`,
        {
          repository,
          elapsed_ms: Date.now() - startedAt,
          reason: error.message,
        },
      );
      return Response.json(
        { ok: false, reason: error.message },
        {
          status: error.kind === "busy" ? 503 : 422,
          headers: {
            "Cache-Control": "no-store",
            ...(error.kind === "busy"
              ? { "Retry-After": "60", [LAYOUT_BUSY_HEADER]: "1" }
              : {}),
          },
        },
      );
    }
    logEvent("error", "diagram_layout.failed", {
      repository,
      elapsed_ms: Date.now() - startedAt,
      error: errorText(error, 400),
    });
    return answer(500, { ok: false, error: errorText(error, 400) });
  }
}
