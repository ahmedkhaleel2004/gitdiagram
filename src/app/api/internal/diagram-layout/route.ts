import { z } from "zod";

import { computeDiagramLayout } from "~/server/diagram-layout/compute";
import {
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
    const layout = await trackWork(
      computeDiagramLayout(artifact.diagram, internalOrigin(request)),
    );
    await writeStoredLayout(username, repo, {
      version,
      chartHash,
      layout,
      laidOutAt: new Date().toISOString(),
    });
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
    logEvent("error", "diagram_layout.failed", {
      repository,
      elapsed_ms: Date.now() - startedAt,
      error: errorText(error, 400),
    });
    return answer(500, { ok: false, error: errorText(error, 400) });
  }
}
