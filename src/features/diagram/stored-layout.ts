/*
 * A public diagram's layout, laid out ahead of time on the server
 * (src/server/diagram-layout/) and kept next to the diagram: the repository
 * page draws it without waiting for Mermaid or ELK. The page names it in its
 * HTML (a preload, so the browser fetches it with the page's own code);
 * the viewer checks it before drawing it (layout-check.ts).
 *
 * Kept small: the repository page's own code imports it.
 */

/** The version of the code that lays diagrams out (next.config.js). */
const DIAGRAM_LAYOUT_VERSION =
  process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "";

/** The address of a public diagram's stored layout, for this version. */
export function storedLayoutPath(
  owner: string,
  repo: string,
  chartHash: string,
): string {
  const query = new URLSearchParams({
    v: DIAGRAM_LAYOUT_VERSION,
    h: chartHash,
  });
  return `/api/diagram-layout/${encodeURIComponent(owner.toLowerCase())}/${encodeURIComponent(repo.toLowerCase())}?${query}`;
}

/** What the layout route answers with a layout. */
interface StoredLayoutBody {
  version: string;
  chartHash: string;
  layout: unknown;
}

export type StoredLayoutFetch =
  | { body: StoredLayoutBody; reason?: undefined }
  | { body?: undefined; reason: string };

const fetches = new Map<string, Promise<StoredLayoutFetch>>();

/**
 * Fetches the stored layout at `path` once per page visit (the page's
 * preload answers it). Never throws: a miss carries its reason.
 */
export function fetchStoredLayout(path: string): Promise<StoredLayoutFetch> {
  let pending = fetches.get(path);
  if (!pending) {
    pending = (async (): Promise<StoredLayoutFetch> => {
      const expected = new URL(path, "https://gitdiagram.invalid").searchParams;
      try {
        const response = await fetch(path, { credentials: "same-origin" });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            reason?: unknown;
          } | null;
          const reason =
            typeof body?.reason === "string" ? body.reason : "unavailable";
          return { reason: `${response.status} ${reason}` };
        }
        const body = (await response.json()) as Partial<StoredLayoutBody>;
        if (body.version !== expected.get("v"))
          return { reason: "laid out by another version" };
        if (body.chartHash !== expected.get("h"))
          return { reason: "laid out for another diagram" };
        return { body: body as StoredLayoutBody };
      } catch (error) {
        return {
          reason: `fetch failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    })();
    fetches.set(path, pending);
  }
  return pending;
}
