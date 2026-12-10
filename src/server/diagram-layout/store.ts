import "server-only";

import { createHash } from "node:crypto";

import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { cloudflareContext } from "~/server/cloudflare-context";
import { readRequiredEnv } from "~/server/storage/config";
import { getJsonObject, putJsonObject } from "~/server/storage/r2";

/*
 * Public diagrams' layouts, laid out ahead of time (compute.ts) and kept in
 * the public bucket next to the diagram: one object per repository and
 * layout version, naming the diagram it was laid out from by the hash of
 * its Mermaid source. A new diagram (a hash that differs) or new layout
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
  laidOutAt: string;
}

/** The version this build lays out with and reads. */
export function currentLayoutVersion(): string {
  return process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "";
}

/** A diagram's Mermaid source as a short, URL-safe hash. */
export function diagramChartHash(diagram: string): string {
  return createHash("sha256").update(diagram).digest("hex").slice(0, 32);
}

const segment = (value: string) =>
  encodeURIComponent(value.trim().toLowerCase());

function storedLayoutKey(version: string, owner: string, repo: string): string {
  return `diagram-layout/v1/${segment(version)}/${segment(owner)}/${segment(repo)}.json`;
}

/**
 * Where layouts live: next to the public diagrams, unless
 * DIAGRAM_LAYOUT_BUCKET names another bucket (the branch preview keeps its
 * own, so it never writes to the live one).
 */
function layoutBucket(): string {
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
