import "server-only";

import {
  storedWalkthrough,
  type Walkthrough,
} from "~/features/diagram/walkthrough";
import { cloudflareContext } from "~/server/cloudflare-context";
import { errorText, logEvent } from "~/server/log";
import { readRequiredEnv } from "~/server/storage/config";
import { getJsonObject, putJsonObject } from "~/server/storage/r2";
import { walkthroughKey } from "./keys";

/*
 * Walkthroughs live beside the public diagrams and are only ever written by
 * scripts/backfill-walkthroughs.ts, for public repositories. Nothing here
 * reads or writes the private bucket.
 *
 * WALKTHROUGH_STORE_DIR (local runs only) keeps them in a folder instead, so
 * the page can be tried without writing anything to production.
 */

function localDir(): string | null {
  const dir = process.env.WALKTHROUGH_STORE_DIR?.trim();
  if (!dir) return null;
  if (cloudflareContext())
    throw new Error("WALKTHROUGH_STORE_DIR is for local runs only.");
  return dir;
}

async function readStored(owner: string, repo: string): Promise<unknown> {
  const key = walkthroughKey(owner, repo);
  const dir = localDir();
  if (!dir) return getJsonObject(readRequiredEnv("R2_PUBLIC_BUCKET"), key);
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  try {
    return JSON.parse(await readFile(join(dir, key), "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface WalkthroughRead {
  walkthrough: Walkthrough | null;
  /** The read failed: whether there is one is not known. */
  error?: unknown;
}

/**
 * A repository's walkthrough, or null when there is none. Never throws: the
 * page has the diagram without it. A failed read, and a stored one that does
 * not fit, are logged.
 */
export async function readWalkthrough(
  owner: string,
  repo: string,
): Promise<WalkthroughRead> {
  const repository = `${owner}/${repo}`;
  try {
    const stored = await readStored(owner, repo);
    if (stored === null) return { walkthrough: null };
    const parsed = storedWalkthrough.safeParse(stored);
    if (parsed.success) return { walkthrough: parsed.data };
    logEvent("error", "walkthrough.invalid", {
      repository,
      error: parsed.error.issues[0]?.message ?? "does not fit",
    });
    return { walkthrough: null };
  } catch (error) {
    logEvent("warn", "walkthrough.read_failed", {
      repository,
      error: errorText(error),
    });
    return { walkthrough: null, error };
  }
}

export async function writeWalkthrough(
  owner: string,
  repo: string,
  walkthrough: Walkthrough,
): Promise<void> {
  const key = walkthroughKey(owner, repo);
  const dir = localDir();
  if (!dir)
    return putJsonObject(
      readRequiredEnv("R2_PUBLIC_BUCKET"),
      key,
      storedWalkthrough.parse(walkthrough),
    );
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  await mkdir(dirname(join(dir, key)), { recursive: true });
  await writeFile(
    join(dir, key),
    JSON.stringify(storedWalkthrough.parse(walkthrough)),
  );
}
