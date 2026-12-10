import { after, type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { layoutMissAllowed } from "~/server/diagram-layout/miss-limit";
import { requestDiagramLayout } from "~/server/diagram-layout/request";
import {
  currentLayoutVersion,
  diagramChartHash,
  readStoredLayout,
  type StoredLayoutRecord,
} from "~/server/diagram-layout/store";
import { errorText, logEvent } from "~/server/log";
import {
  getPublicDiagramPreview,
  writePublicDiagramPreview,
} from "~/server/storage/artifact-store";
import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";

// The value is only ever compared against a stored ISO timestamp, so anything
// longer than one cannot match and has no reason to reach storage.
const MAX_LAST_SUCCESSFUL_AT_LENGTH = 64;

const previewQuerySchema = z.object({
  username: githubUsernameSchema,
  repo: githubRepoSchema,
  lastSuccessfulAt: z
    .string()
    .trim()
    .max(MAX_LAST_SUCCESSFUL_AT_LENGTH)
    .optional(),
  // The layout version the browse page draws with: asks for the diagram's
  // stored layout alongside it (src/server/diagram-layout/).
  layout: z
    .string()
    .trim()
    .regex(/^[0-9a-z]{1,64}$/i)
    .optional(),
});

type LayoutRead = { record: StoredLayoutRecord | null } | { error: unknown };

/**
 * What the preview carries about the diagram's stored layout: the layout
 * itself (the browser checks it field by field before drawing it,
 * layout-check.ts), or why there is none.
 */
function layoutPart(
  read: LayoutRead | null,
  requested: string | undefined,
  diagram: string,
): { layout?: StoredLayoutRecord["layout"]; layoutMiss?: string } {
  if (requested === undefined) return {};
  if (!read) return { layoutMiss: "other version" };
  if ("error" in read) return { layoutMiss: "storage unavailable" };
  if (!read.record) return { layoutMiss: "not laid out yet" };
  if (read.record.chartHash !== diagramChartHash(diagram))
    return { layoutMiss: "laid out for an older diagram" };
  return { layout: read.record.layout };
}

export async function GET(request: NextRequest) {
  const parsed = previewQuerySchema.safeParse({
    username: request.nextUrl.searchParams.get("username") ?? undefined,
    repo: request.nextUrl.searchParams.get("repo") ?? undefined,
    lastSuccessfulAt:
      request.nextUrl.searchParams.get("lastSuccessfulAt") ?? undefined,
    layout: request.nextUrl.searchParams.get("layout") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid username or repo." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const {
    username,
    repo,
    lastSuccessfulAt: expectedLastSuccessfulAt,
    layout: layoutVersion,
  } = parsed.data;

  // Both at once: the diagram and, for this release's layout version, its
  // stored layout. A layout that cannot be read never fails the preview.
  const layoutRead: Promise<LayoutRead | null> =
    layoutVersion !== undefined && layoutVersion === currentLayoutVersion()
      ? readStoredLayout(username, repo, layoutVersion).then(
          (record) => ({ record }),
          (error: unknown) => ({ error }),
        )
      : Promise.resolve(null);
  let preview: Awaited<ReturnType<typeof getPublicDiagramPreview>>;
  try {
    preview = await getPublicDiagramPreview({
      username,
      repo,
      expectedLastSuccessfulAt,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "diagram_preview.read_failed",
        error: error instanceof Error ? error.message : "Unknown error",
      }),
    );
    return NextResponse.json(
      { error: "Preview is temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!preview?.diagram) {
    return NextResponse.json(
      { error: "Preview unavailable." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const servedPreview = preview;
  const read = await layoutRead;
  const stored = layoutPart(read, layoutVersion, servedPreview.diagram);
  if (stored.layoutMiss) {
    const repository = `${username}/${repo}`.toLowerCase();
    const reason = stored.layoutMiss;
    logEvent(
      reason === "storage unavailable" ? "error" : "info",
      "diagram_preview.layout_miss",
      {
        repository,
        reason,
        ...(read && "error" in read ? { error: errorText(read.error) } : {}),
      },
    );
    // Laid out for the next hover (and the repository page), within the
    // same limits as the layout route's misses.
    if (
      reason === "not laid out yet" ||
      reason === "laid out for an older diagram"
    ) {
      const chartHash = diagramChartHash(servedPreview.diagram);
      after(async () => {
        if (await layoutMissAllowed(request, repository))
          await requestDiagramLayout(username, repo, chartHash, reason);
        else
          logEvent("warn", "diagram_layout.miss_limited", {
            repository,
            reason,
          });
      });
    }
  }
  if (
    servedPreview.source === "artifact" &&
    expectedLastSuccessfulAt === servedPreview.lastSuccessfulAt
  ) {
    after(async () => {
      try {
        await writePublicDiagramPreview({
          username,
          repo,
          diagram: servedPreview.diagram,
          lastSuccessfulAt: servedPreview.lastSuccessfulAt,
        });
      } catch (error) {
        console.warn(
          JSON.stringify({
            event: "diagram_preview.sidecar_backfill_failed",
            username,
            repo,
            error: error instanceof Error ? error.message : "Unknown error",
          }),
        );
      }
    });
  }

  return NextResponse.json(
    {
      diagram: servedPreview.diagram,
      lastSuccessfulAt: servedPreview.lastSuccessfulAt,
      ...stored,
    },
    {
      headers: {
        "Cache-Control":
          "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
      },
    },
  );
}
