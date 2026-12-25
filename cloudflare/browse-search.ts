// The one Durable Object that answers browse searches for every server
// isolate (binding BROWSE_SEARCH, wrangler.jsonc). Each isolate used to load
// its own copy of the index (13.5 MB gzipped, about 130 ms of CPU) before its
// first search and again every five minutes, so most searches waited for it.
//
// The servers do not bind it: they ask through their existing
// WORKER_SELF_REFERENCE (BROWSE_SEARCH_PATH), so one deploy carries both
// sides in any order. Until this Worker is live, and whenever the object has
// no answer, src/server/browse-index-cache.ts reads the index itself.

import { DurableObject } from "cloudflare:workers";
import {
  BrowseSearchCopy,
  type BrowseIndexBucket,
} from "../src/features/browse/search-copy";
import { isAuthorizedWarmRequest } from "../src/lib/cloudflare-edge";

export interface BrowseSearchEnv {
  BROWSE_SEARCH?: DurableObjectNamespace<BrowseSearch>;
  /** The public bucket, where the browse index lives. */
  BROWSE_INDEX?: BrowseIndexBucket;
  CRON_SECRET?: string;
}

export class BrowseSearch extends DurableObject<BrowseSearchEnv> {
  private readonly copy = new BrowseSearchCopy(this.env.BROWSE_INDEX!);

  override fetch(request: Request): Promise<Response> {
    return this.copy.answer(request);
  }
}

/** BROWSE_SEARCH_PATH: only for the servers, which hold CRON_SECRET. */
export async function browseSearch(
  request: Request,
  env: BrowseSearchEnv,
): Promise<Response> {
  if (!isAuthorizedWarmRequest(request.headers, env.CRON_SECRET))
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  if (!env.BROWSE_SEARCH || !env.BROWSE_INDEX)
    return Response.json({ error: "Not bound." }, { status: 501 });
  // Next to the placed server and the bucket. Only its first use decides.
  return env.BROWSE_SEARCH.get(env.BROWSE_SEARCH.idFromName("index"), {
    locationHint: "enam",
  }).fetch(request);
}
