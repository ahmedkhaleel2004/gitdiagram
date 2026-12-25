import { cronRefusal } from "~/server/http/shared-secret";
import { drainPendingBrowseIndex } from "~/server/storage/browse-diagrams";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const refused = cronRefusal(request);
  if (refused) return refused;

  try {
    const entryCount = await drainPendingBrowseIndex();
    return Response.json(
      { ok: true, entry_count: entryCount },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "browse.index.cron_drain_failed",
        error: error instanceof Error ? error.message : "Unknown error",
      }),
    );
    return Response.json(
      { ok: false, error: "Browse index drain failed." },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
