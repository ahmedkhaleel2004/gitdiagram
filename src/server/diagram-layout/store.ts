import "server-only";

import type { CarvedLayout } from "~/features/diagram/carved-layout";
import type { StoredCarvings } from "~/features/diagram/first-drawing";
import type { StoredTextWidths } from "~/features/diagram/text-widths";
import { cloudflareContext } from "~/server/cloudflare-context";
import { readRequiredEnv } from "~/server/storage/config";
import {
  getJsonObject,
  getJsonObjectWithEtag,
  putJsonObject,
} from "~/server/storage/r2";
import { storedLayoutKey } from "./keys";

/*
 * Public diagrams' layouts, laid out ahead of time (compute.ts) and kept in
 * the public bucket next to the diagram: one object per repository and
 * layout version, naming the diagram it was laid out from by the hash of
 * its Mermaid source (keys.ts: one folder per repository, so a deleted
 * diagram's layouts go with it). A new diagram (a hash that differs) or new layout
 * code (another version) is a miss, and the browser lays the diagram out
 * itself, as it does without one. Only public diagrams are ever laid out
 * here; a private diagram never comes near this bucket.
 *
 * DIAGRAM_LAYOUT_STORE_DIR (development only) keeps them in a local folder
 * instead, so the whole path can be tried against production's diagrams
 * without writing anything to production.
 */

export interface StoredLayoutRecord {
  /** The layout code's version (scripts/diagram-layout-version.mjs). */
  version: string;
  /** diagramChartHash of the diagram it was laid out from. */
  chartHash: string;
  layout: CarvedLayout;
  /** Its text's widths as the repository page draws it (text-widths.ts). */
  text?: StoredTextWidths;
  /**
   * What the repository page weighs to draw it (first-drawing.ts), worked
   * out from this very layout. Only the page's server reads them: never part
   * of an answer to a browser. Missing, or another version's, until the page
   * renders next (carvings.ts).
   */
  carvings?: StoredCarvings;
  laidOutAt: string;
}

/** The version this build lays out with and reads. */
export function currentLayoutVersion(): string {
  return process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "";
}

/** The version this build weighs carvings with (diagram-carving-version.mjs). */
export function currentCarvingVersion(): string {
  return process.env.DIAGRAM_CARVING_VERSION ?? "";
}

export { diagramChartHash } from "./keys";

/**
 * Where layouts (and drawn README pictures, src/server/og/stored-picture.ts)
 * live: next to the public diagrams, unless DIAGRAM_LAYOUT_BUCKET names
 * another bucket (the branch preview keeps its own, so it never writes to
 * the live one).
 */
export function layoutBucket(): string {
  return (
    process.env.DIAGRAM_LAYOUT_BUCKET?.trim() ||
    readRequiredEnv("R2_PUBLIC_BUCKET")
  );
}

function localDir(): string | null {
  const dir = process.env.DIAGRAM_LAYOUT_STORE_DIR?.trim();
  if (!dir) return null;
  // Never on Cloudflare, which has no filesystem to keep them in.
  if (cloudflareContext())
    throw new Error("DIAGRAM_LAYOUT_STORE_DIR is for local runs only.");
  return dir;
}

/** Whether layouts are kept in a local folder (never production's bucket). */
export function layoutsStoredLocally(): boolean {
  return localDir() !== null;
}

async function localPath(key: string): Promise<string> {
  const { join } = await import("node:path");
  return join(localDir()!, key);
}

export async function readStoredLayout(
  owner: string,
  repo: string,
  version = currentLayoutVersion(),
): Promise<StoredLayoutRecord | null> {
  const key = storedLayoutKey(version, owner, repo);
  if (localDir()) {
    const { readFile } = await import("node:fs/promises");
    try {
      return JSON.parse(
        await readFile(await localPath(key), "utf8"),
      ) as StoredLayoutRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  return getJsonObject<StoredLayoutRecord>(layoutBucket(), key);
}

export async function writeStoredLayout(
  owner: string,
  repo: string,
  record: StoredLayoutRecord,
): Promise<void> {
  const key = storedLayoutKey(record.version, owner, repo);
  if (localDir()) {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    const path = await localPath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(record));
    return;
  }
  await putJsonObject(layoutBucket(), key, record);
}

/**
 * Adds `carvings` to the stored layout they were worked out from (`from`, as
 * the page read it), and says whether it did. Never over anything newer: the
 * object is read again and must still hold that very layout, and the write
 * goes through only onto the object just read. "kept": another render was
 * first; "changed": a new layout is there, or none (a deleted diagram).
 */
export async function writeStoredCarvings(
  owner: string,
  repo: string,
  from: StoredLayoutRecord,
  carvings: StoredCarvings,
): Promise<"stored" | "kept" | "changed"> {
  const key = storedLayoutKey(currentLayoutVersion(), owner, repo);
  const local = localDir() !== null;
  const read = local
    ? { value: await readStoredLayout(owner, repo), etag: "" }
    : await getJsonObjectWithEtag<StoredLayoutRecord>(layoutBucket(), key);
  const now = read?.value;
  if (
    !now ||
    now.chartHash !== from.chartHash ||
    JSON.stringify([now.layout, now.text]) !==
      JSON.stringify([from.layout, from.text])
  )
    return "changed";
  if (JSON.stringify(now.carvings) === JSON.stringify(carvings)) return "kept";
  const record = { ...now, carvings };
  if (local) {
    await writeStoredLayout(owner, repo, record);
    return "stored";
  }
  try {
    await putJsonObject(layoutBucket(), key, record, { ifMatch: read.etag });
    return "stored";
  } catch (error) {
    if (error instanceof Error && error.name === "PreconditionFailed")
      return "changed";
    throw error;
  }
}
