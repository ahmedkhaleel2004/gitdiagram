// The one Durable Object that answers browse searches for every server
// isolate. Each isolate used to load its own copy of the index (13.5 MB
// gzipped, about 130 ms of CPU) before its first search and again every five
// minutes, so most searches waited for it.
//
// A Worker of its own: an object can share its isolate's 128 MB with others
// of the same script, and running out of memory here must never reset the
// render containers' objects or a model call in UsRelay. Both servers bind
// the class (BROWSE_SEARCH); src/server/browse-index-cache.ts asks it, and
// reads the index itself whenever it has no answer.

import { DurableObject } from "cloudflare:workers";
import {
  BrowseSearchCopy,
  type BrowseIndexBucket,
} from "../../../src/features/browse/search-copy";

interface Env {
  BROWSE_INDEX: BrowseIndexBucket;
}

export class BrowseSearch extends DurableObject<Env> {
  private readonly copy = new BrowseSearchCopy(this.env.BROWSE_INDEX);

  override fetch(request: Request): Promise<Response> {
    return this.copy.answer(request);
  }
}

// It has no address; a Worker needs a handler all the same.
export default {
  fetch: () => new Response(null, { status: 404 }),
} satisfies ExportedHandler;
