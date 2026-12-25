import { revalidateTag } from "next/cache";
import { cronRefusal } from "~/server/http/shared-secret";
import { rebuildRelatedDiagrams } from "~/server/storage/related-diagrams";
import { RELATED_SHARDS_TAG } from "~/server/storage/related-diagrams-read";

// Daily cron (wrangler.jsonc): rebuilds the "More {language} diagrams" shards
// from the browse index. Runs where the visitor is, like every internal route.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const refused = cronRefusal(request);
  if (refused) return refused;

  try {
    const result = await rebuildRelatedDiagrams();
    // Pages that read a shard before it changed (or existed) pick up the new
    // one on their next render; "max" serves the old copy once meanwhile.
    revalidateTag(RELATED_SHARDS_TAG, "max");
    return Response.json(
      { ok: true, ...result },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "related.rebuild_failed",
        error: error instanceof Error ? error.message : "Unknown error",
      }),
    );
    return Response.json(
      { ok: false, error: "Related diagrams rebuild failed." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
