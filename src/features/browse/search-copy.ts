import type { BrowsePageResult, BrowseQuery } from "./catalog";
import {
  BROWSE_MANIFEST_KEY,
  freeCompactBrowseIndex,
  getBrowsePageFromCompactIndex,
  readCompactBrowseIndex,
  type CompactBrowseIndex,
} from "./compact-index";

/** The oldest check of storage any reader of the browse index answers from. */
export const BROWSE_INDEX_MAX_AGE_MS = 5 * 60 * 1000;
const REFRESH_EVERY_MS = 60 * 1000;
// A read running this long is taken for dead and started again.
const ABANDONED_AFTER_MS = 30 * 1000;

interface StoredObject {
  etag: string;
  /** Missing when `onlyIf` said the caller already holds this version. */
  body?: ReadableStream<Uint8Array<ArrayBuffer>>;
}

/** What it uses of a Workers R2 binding. */
export interface BrowseIndexBucket {
  get(
    key: string,
    options?: { onlyIf?: { etagDoesNotMatch: string } },
  ): Promise<StoredObject | null>;
}

/** What the servers send for one page (src/server/browse-index-cache.ts). */
export interface BrowseSearchRequest {
  query: BrowseQuery;
  /** How long ago storage may have been checked, at most. */
  maxAgeMs: number;
}

/**
 * The one loaded copy of the compact browse index that every server isolate
 * asks (the Durable Object in workers/browse-search holds it). It never
 * makes a search wait: without a copy, or with one checked longer ago than
 * the caller accepts, it says so at once and reads storage behind it.
 */
export class BrowseSearchCopy {
  private kept: {
    index: CompactBrowseIndex;
    manifestEtag: string;
    checkedAt: number;
  } | null = null;
  private refreshing: { done: Promise<boolean>; startedAt: number } | null =
    null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private askedAt = 0;

  constructor(private readonly bucket: BrowseIndexBucket) {}

  /**
   * POST a `BrowseSearchRequest` for a page, 204 when there is no current copy
   * yet; GET checks storage now.
   */
  async answer(request: Request): Promise<Response> {
    this.askedAt = Date.now();
    this.stayLoaded();
    if (request.method === "GET") {
      const current = await this.refresh();
      return Response.json(
        { current, total: this.kept?.index.count ?? null },
        { status: current ? 200 : 503 },
      );
    }
    const { query, maxAgeMs } = (await request.json()) as BrowseSearchRequest;
    const page = this.page(query, maxAgeMs);
    return page ? Response.json(page) : new Response(null, { status: 204 });
  }

  private page(query: BrowseQuery, maxAgeMs: number): BrowsePageResult | null {
    const age = this.kept ? Date.now() - this.kept.checkedAt : Infinity;
    if (!this.kept || age > Math.min(maxAgeMs, BROWSE_INDEX_MAX_AGE_MS)) {
      void this.refresh();
      return null;
    }
    return getBrowsePageFromCompactIndex(this.kept.index, query);
  }

  /**
   * Checks storage every minute while anyone is asking. The pending timer is
   * also what keeps the copy: Cloudflare puts an object with nothing pending
   * to sleep after ten idle seconds, and its memory with it.
   */
  private stayLoaded() {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      if (Date.now() - this.askedAt >= BROWSE_INDEX_MAX_AGE_MS) return;
      this.stayLoaded();
      void this.refresh();
    }, REFRESH_EVERY_MS);
  }

  /** Whether the copy is storage's current one now. Never throws. */
  private refresh(): Promise<boolean> {
    const now = Date.now();
    if (this.refreshing && now - this.refreshing.startedAt < ABANDONED_AFTER_MS)
      return this.refreshing.done;
    const run = {
      startedAt: now,
      done: this.read(now)
        .then(
          () => true,
          (error: unknown) => {
            console.error(
              JSON.stringify({
                event: "browse.search_copy.refresh_failed",
                holds: this.kept?.index.generation ?? null,
                error: error instanceof Error ? error.message : "unknown",
              }),
            );
            return false;
          },
        )
        .finally(() => {
          if (this.refreshing === run) this.refreshing = null;
        }),
    };
    this.refreshing = run;
    return run.done;
  }

  private async read(startedAt: number): Promise<void> {
    const held = this.kept;
    const stored = await this.bucket.get(
      BROWSE_MANIFEST_KEY,
      held ? { onlyIf: { etagDoesNotMatch: held.manifestEtag } } : undefined,
    );
    if (!stored) throw new Error("No browse index manifest.");
    if (!stored.body) {
      this.confirm(held, startedAt);
      return;
    }
    const manifest = (await new Response(
      stored.body.pipeThrough(new DecompressionStream("gzip")),
    ).json()) as { generation?: unknown; compactKey?: unknown };
    if (typeof manifest.compactKey !== "string")
      throw new Error("The manifest names no compact copy.");
    const manifestEtag = stored.etag;
    if (held && held.index.generation === manifest.generation) {
      this.confirm(held, startedAt, manifestEtag);
      return;
    }
    const columns = await this.bucket.get(manifest.compactKey);
    if (!columns?.body) throw new Error("The compact copy is missing.");
    const index = await readCompactBrowseIndex(columns.body, {
      asBytes: true,
    });
    if (index.generation !== manifest.generation)
      throw new Error(`The compact copy holds ${index.generation}.`);
    this.keep({ index, manifestEtag, checkedAt: startedAt });
  }

  /** Still current, unless a read given up on replaced (and freed) it. */
  private confirm(
    held: BrowseSearchCopy["kept"],
    checkedAt: number,
    manifestEtag = held?.manifestEtag,
  ) {
    if (held && manifestEtag && this.kept === held)
      this.kept = { ...held, manifestEtag, checkedAt };
  }

  /** A read given up on may still finish: it never replaces a later one. */
  private keep(next: NonNullable<BrowseSearchCopy["kept"]>) {
    const before = this.kept;
    if (before && next.checkedAt < before.checkedAt) {
      freeCompactBrowseIndex(next.index);
      return;
    }
    this.kept = next;
    // Only this object holds a copy, and never past the end of one answer.
    if (before) freeCompactBrowseIndex(before.index);
  }
}
