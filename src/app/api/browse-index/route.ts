import {
  BROWSE_MANIFEST_ONLY_HEADER,
  BROWSE_NEEDS_FULL_INDEX_HEADER,
} from "~/lib/cloudflare-edge";
import { getCachedBrowsePage } from "~/server/browse-index-cache";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const manifestOnly = request.headers.get(BROWSE_MANIFEST_ONLY_HEADER) === "1";
  const result = await getCachedBrowsePage(
    {
      q: searchParams.get("q"),
      sort: searchParams.get("sort"),
      minStars: searchParams.get("minStars"),
      page: searchParams.get("page"),
    },
    manifestOnly ? { manifestOnly: true } : undefined,
  );

  if (!result) {
    if (manifestOnly) {
      return new Response(null, {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          [BROWSE_NEEDS_FULL_INDEX_HEADER]: "1",
        },
      });
    }
    return Response.json(
      { error: "Browse index unavailable." },
      {
        status: 404,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  return Response.json(result, {
    headers: {
      "Cache-Control": "public, max-age=60",
      "CDN-Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
      "Vercel-CDN-Cache-Control":
        "public, max-age=300, stale-while-revalidate=86400",
    },
  });
}
