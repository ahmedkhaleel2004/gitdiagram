import { randomUUID } from "node:crypto";

import {
  getBrowsePageFromEntries,
  RELEVANCE_ROTATION_POOL,
  toRepoKey,
} from "~/features/browse/catalog";
import {
  buildCompactBrowseIndex,
  compactEntries,
  compactTopEntries,
  getBrowsePageFromCompactIndex,
  gzipCompactBrowseIndex,
  readCompactBrowseIndex,
  type CompactBrowseIndex,
} from "~/features/browse/compact-index";
import type {
  BrowseIndexEntry,
  BrowsePageResult,
  BrowseQuery,
  RecentBrowseIndex,
} from "~/features/browse/catalog";
import { cloudflareContext } from "~/server/cloudflare-context";
import { readRequiredEnv } from "./config";
import { withDistributedLock } from "./distributed-lock";
import {
  deleteObject,
  getGzipJsonObject,
  getGzipJsonObjectWithEtag,
  getJsonObject,
  getObjectStream,
  putBinaryObject,
  putGzipJsonObject,
} from "./r2";
import type { ObjectReadResult, ObjectWriteCondition } from "./r2";
import {
  acknowledgePendingBrowseIndexEntries,
  dropPendingBrowseIndexEntry,
  enqueuePendingBrowseIndexEntry,
  readPendingBrowseIndexEntries,
} from "./browse-index-pending";

const LEGACY_PUBLIC_BROWSE_INDEX_KEY = "public/v1/_meta/browse-index.json";
const PUBLIC_BROWSE_INDEX_KEY = "public/v2/_meta/browse-index.json.gz";
const PUBLIC_RECENT_BROWSE_INDEX_KEY = "public/v2/_meta/browse-recent.json.gz";
const PUBLIC_BROWSE_MANIFEST_KEY =
  "public/v3/_meta/browse-index-manifest.json.gz";
const PUBLIC_BROWSE_SNAPSHOT_PREFIX = "public/v3/_meta/browse-index-snapshot-";
// The same snapshot in columns (features/browse/compact-index.ts), which the
// server that answers searches reads instead: parsed, the JSON snapshot no
// longer fits in its isolate's 128 MB.
const PUBLIC_BROWSE_COMPACT_PREFIX = "public/v3/_meta/browse-index-compact-";
const PUBLIC_BROWSE_INDEX_LOCK_KEY = "lock:v1:public-browse-index";
const BROWSE_INDEX_WRITE_ATTEMPTS = 3;
const BROWSE_INDEX_LOCK_TTL_MS = 60_000;
const BROWSE_INDEX_LOCK_WAIT_MS = 10_000;
const BROWSE_INDEX_RETAINED_SNAPSHOTS = 8;
export const RECENT_BROWSE_INDEX_SIZE = 2_000;
/** The most-starred diagrams kept in the manifest: that list's first 50 pages. */
export const STARRED_BROWSE_INDEX_SIZE = 1_000;
/** The default order's first diagrams kept in the manifest: its first 50 pages. */
export const RELEVANT_BROWSE_INDEX_SIZE = RELEVANCE_ROTATION_POOL;

export type { BrowseIndexEntry, BrowsePageResult, BrowseQuery };

/**
 * The whole index as read: in columns when the manifest names a compact
 * snapshot of its generation, else the JSON snapshot's entries (an index
 * written before the columns were).
 */
export type BrowseIndexSource = BrowseIndexEntry[] | CompactBrowseIndex;

interface LegacyBrowseIndexPayload {
  version: 1 | 2;
  updatedAt: string;
  entries: BrowseIndexEntry[];
}

interface RecentBrowseIndexPayload extends RecentBrowseIndex {
  version: 1;
  updatedAt: string;
}

interface BrowseIndexSnapshotPayload {
  version: 3;
  generation: string;
  updatedAt: string;
  entries: BrowseIndexEntry[];
}

interface BrowseIndexManifestPayload extends RecentBrowseIndex {
  version: 3;
  generation: string;
  updatedAt: string;
  snapshotKey: string;
  /** The same snapshot in columns; missing from manifests written before. */
  compactKey?: string;
  retainedSnapshotKeys?: string[];
}

interface StoredBrowseIndex {
  source: BrowseIndexSource;
  activeSnapshotKey: string | null;
  retainedSnapshotKeys: string[];
  manifestEtag: string | null;
  hasPrecomputedLists?: boolean;
  /** Read from columns of its generation (else the drain writes them). */
  hasCompact?: boolean;
}

type PutGzipJsonObjectFn = typeof putGzipJsonObject;
type PutBinaryObjectFn = typeof putBinaryObject;
type DeleteObjectFn = typeof deleteObject;
type ReadJsonObjectFn = <T>(bucket: string, key: string) => Promise<T | null>;
type ReadJsonObjectWithEtagFn = <T>(
  bucket: string,
  key: string,
) => Promise<ObjectReadResult<T> | null>;

export class BrowseIndexNotFoundError extends Error {
  constructor() {
    super(
      `Browse index missing at ${PUBLIC_BROWSE_MANIFEST_KEY} and legacy fallbacks.`,
    );
    this.name = "BrowseIndexNotFoundError";
  }
}

/**
 * Where the browse index lives: the public bucket, unless BROWSE_INDEX_BUCKET
 * names another (the branch preview reads its own copy, so its code never
 * rewrites the live index).
 */
function getPublicBucket(): string {
  return (
    process.env.BROWSE_INDEX_BUCKET?.trim() ||
    readRequiredEnv("R2_PUBLIC_BUCKET")
  );
}

function compareIsoDatesDescending(left: string, right: string) {
  const difference = Date.parse(right) - Date.parse(left);
  return Number.isFinite(difference) && difference !== 0 ? difference : 0;
}

function compareBrowseEntriesByRecent(
  left: BrowseIndexEntry,
  right: BrowseIndexEntry,
) {
  return (
    compareIsoDatesDescending(left.lastSuccessfulAt, right.lastSuccessfulAt) ||
    toRepoKey(left).localeCompare(toRepoKey(right))
  );
}

function normalizeLanguage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const language = value.trim().slice(0, 64);
  return language || null;
}

function normalizeBrowseIndexEntry(entry: BrowseIndexEntry): BrowseIndexEntry {
  const language = normalizeLanguage(entry.language);
  return {
    username: entry.username.trim().toLowerCase(),
    repo: entry.repo.trim().toLowerCase(),
    lastSuccessfulAt: entry.lastSuccessfulAt,
    stargazerCount:
      typeof entry.stargazerCount === "number" ? entry.stargazerCount : null,
    // Left out when unknown: most of the index predates it, and an explicit
    // null on every entry would grow the snapshot by megabytes.
    ...(language ? { language } : {}),
    ...(entry.renamed === true ? { renamed: true as const } : {}),
  };
}

/** The preferred entry, keeping a language only the other one knew. */
function mergeBrowseIndexEntries(
  existing: BrowseIndexEntry | undefined,
  incoming: BrowseIndexEntry,
): BrowseIndexEntry {
  const preferred = pickPreferredEntry(existing, incoming);
  const other = preferred === incoming ? existing : incoming;
  const language = preferred.language ?? other?.language;
  const renamed = preferred.renamed ?? other?.renamed;
  if (preferred.language === language && preferred.renamed === renamed) {
    return preferred;
  }
  return {
    ...preferred,
    ...(language ? { language } : {}),
    ...(renamed ? { renamed } : {}),
  };
}

function pickPreferredEntry(
  existing: BrowseIndexEntry | undefined,
  incoming: BrowseIndexEntry,
): BrowseIndexEntry {
  if (!existing) {
    return incoming;
  }

  const existingTime = Date.parse(existing.lastSuccessfulAt);
  const incomingTime = Date.parse(incoming.lastSuccessfulAt);

  if (Number.isFinite(incomingTime) && incomingTime > existingTime) {
    return incoming;
  }

  if (
    incomingTime === existingTime &&
    existing.stargazerCount === null &&
    incoming.stargazerCount !== null
  ) {
    return incoming;
  }

  return existing;
}

function normalizeBrowseIndexEntries(
  entries: BrowseIndexEntry[],
): BrowseIndexEntry[] {
  const deduped = new Map<string, BrowseIndexEntry>();

  for (const rawEntry of entries) {
    const entry = normalizeBrowseIndexEntry(rawEntry);
    const repoKey = toRepoKey(entry);
    deduped.set(repoKey, mergeBrowseIndexEntries(deduped.get(repoKey), entry));
  }

  return Array.from(deduped.values()).sort(compareBrowseEntriesByRecent);
}

function insertRecentEntry(
  entries: BrowseIndexEntry[],
  entry: BrowseIndexEntry,
) {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const candidate = entries[middle];
    if (candidate && compareBrowseEntriesByRecent(candidate, entry) <= 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  entries.splice(low, 0, entry);
}

function applyBrowseIndexEntry(
  entries: BrowseIndexEntry[],
  rawEntry: BrowseIndexEntry,
): boolean {
  const entry = normalizeBrowseIndexEntry(rawEntry);
  const existingIndex = entries.findIndex(
    (candidate) =>
      candidate.username === entry.username && candidate.repo === entry.repo,
  );
  const existingEntry = entries[existingIndex];
  const merged = mergeBrowseIndexEntries(existingEntry, entry);
  if (existingEntry && merged === existingEntry) {
    return false;
  }
  if (
    existingEntry &&
    pickPreferredEntry(existingEntry, entry) === existingEntry
  ) {
    // Same position in the order; only the language was learned.
    entries[existingIndex] = merged;
    return true;
  }

  if (existingIndex >= 0) {
    entries.splice(existingIndex, 1);
  }
  insertRecentEntry(entries, merged);
  return true;
}

function createBrowseSnapshotKey(generation: string): string {
  return `${PUBLIC_BROWSE_SNAPSHOT_PREFIX}${generation}.json.gz`;
}

function compactKeyForSnapshot(snapshotKey: string): string {
  return `${PUBLIC_BROWSE_COMPACT_PREFIX}${snapshotKey.slice(
    PUBLIC_BROWSE_SNAPSHOT_PREFIX.length,
    -".json.gz".length,
  )}.bin.gz`;
}

function isBrowseCompactKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(PUBLIC_BROWSE_COMPACT_PREFIX) &&
    value.endsWith(".bin.gz")
  );
}

/** Every entry of a source, as an array the caller may change. */
function entriesOf(source: BrowseIndexSource): BrowseIndexEntry[] {
  return Array.isArray(source) ? source : compactEntries(source);
}

export class BrowseIndexColumnsUnreadableError extends Error {
  constructor(generation: string, reason: string) {
    super(`Browse index columns of ${generation} unreadable: ${reason}`);
    this.name = "BrowseIndexColumnsUnreadableError";
  }
}

/**
 * The compact snapshot of a generation, or null when it does not exist.
 * Columns that cannot be read, or are of another generation, throw (logged):
 * a request then fails plainly rather than load the JSON snapshot, which no
 * longer fits beside anything else in the isolate. Only the writer reads the
 * JSON then, and writes the columns again.
 */
async function readCompactSnapshot(
  compactKey: string,
  generation: string,
): Promise<CompactBrowseIndex | null> {
  let reason: string;
  try {
    const stream = await getObjectStream(getPublicBucket(), compactKey);
    if (!stream) return null;
    const index = await readCompactBrowseIndex(stream);
    if (index.generation === generation) return index;
    reason = `holds generation ${index.generation}`;
  } catch (error) {
    reason = error instanceof Error ? error.message : "Unknown error";
  }
  console.error(
    JSON.stringify({
      event: "browse.index.compact_unreadable",
      generation,
      error: reason,
    }),
  );
  throw new BrowseIndexColumnsUnreadableError(generation, reason);
}

function isBrowseSnapshotKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(PUBLIC_BROWSE_SNAPSHOT_PREFIX) &&
    value.endsWith(".json.gz")
  );
}

/**
 * The committed index. `forWriting`: columns that cannot be read give way to
 * the JSON snapshot (so the writer can write them again) instead of failing.
 */
async function readStoredBrowseIndex(
  { forWriting }: { forWriting: boolean } = { forWriting: true },
): Promise<StoredBrowseIndex | null> {
  return readStoredBrowseIndexWith(
    getGzipJsonObject,
    getJsonObject,
    getGzipJsonObjectWithEtag,
    forWriting,
  );
}

const manifestSnapshotHints = new WeakMap<
  RecentBrowseIndex,
  { snapshotKey: string; generation: string; compactKey?: string }
>();

/**
 * The whole index, in columns once the manifest names them (see
 * `BrowseIndexSource`). Given the manifest's recent index, it is not read
 * again.
 */
/** Whether the manifest this recent index came from names a compact copy. */
export function browseIndexHasCompactCopy(recent: RecentBrowseIndex): boolean {
  return Boolean(manifestSnapshotHints.get(recent)?.compactKey);
}

export async function readBrowseIndex(
  recentHint?: RecentBrowseIndex | null,
): Promise<BrowseIndexSource | null> {
  const hint = recentHint ? manifestSnapshotHints.get(recentHint) : undefined;
  if (hint?.compactKey) {
    // Missing: a newer generation retired it, so read the current one.
    const compact = await readCompactSnapshot(hint.compactKey, hint.generation);
    if (compact) return compact;
  } else if (hint) {
    const snapshot = await getGzipJsonObject<BrowseIndexSnapshotPayload>(
      getPublicBucket(),
      hint.snapshotKey,
    );
    if (snapshot?.version === 3 && snapshot.generation === hint.generation) {
      return snapshot.entries ?? [];
    }
  }
  return (await readStoredBrowseIndex({ forWriting: false }))?.source ?? null;
}

/**
 * Every entry of the index (the daily jobs that walk all of it). Holds about
 * 60 MB at 300k entries: never on a request path.
 */
export async function readBrowseIndexEntries(): Promise<
  BrowseIndexEntry[] | null
> {
  const stored = await readStoredBrowseIndex();
  return stored && entriesOf(stored.source);
}

export async function readRecentBrowseIndex(): Promise<RecentBrowseIndex | null> {
  const manifest = await getGzipJsonObject<BrowseIndexManifestPayload>(
    getPublicBucket(),
    PUBLIC_BROWSE_MANIFEST_KEY,
  );
  if (
    manifest?.version === 3 &&
    typeof manifest.generation === "string" &&
    isBrowseSnapshotKey(manifest.snapshotKey)
  ) {
    const recent: RecentBrowseIndex = {
      entries: manifest.entries ?? [],
      total: manifest.total ?? 0,
      ...(Array.isArray(manifest.starred) && { starred: manifest.starred }),
      ...(Array.isArray(manifest.relevant) && {
        relevant: manifest.relevant,
      }),
    };
    manifestSnapshotHints.set(recent, {
      snapshotKey: manifest.snapshotKey,
      generation: manifest.generation,
      ...(isBrowseCompactKey(manifest.compactKey) && {
        compactKey: manifest.compactKey,
      }),
    });
    return recent;
  }

  const stored = await getGzipJsonObject<RecentBrowseIndexPayload>(
    getPublicBucket(),
    PUBLIC_RECENT_BROWSE_INDEX_KEY,
  );
  if (!stored) {
    return null;
  }

  return {
    entries: stored.entries ?? [],
    total: stored.total ?? 0,
  };
}

export async function migrateBrowseIndexToAtomicV3(): Promise<number> {
  return withDistributedLock({
    key: PUBLIC_BROWSE_INDEX_LOCK_KEY,
    ttlMs: BROWSE_INDEX_LOCK_TTL_MS,
    waitMs: BROWSE_INDEX_LOCK_WAIT_MS,
    callback: async () =>
      (
        await materializePendingBrowseIndex({
          generation: randomUUID(),
          requireExistingIndex: true,
        })
      ).length,
  });
}

async function readStoredBrowseIndexWith(
  getGzipJsonObjectFn: ReadJsonObjectFn,
  getJsonObjectFn: ReadJsonObjectFn,
  getManifestFn: ReadJsonObjectWithEtagFn,
  forWriting: boolean,
): Promise<StoredBrowseIndex | null> {
  const manifestResult = await getManifestFn<BrowseIndexManifestPayload>(
    getPublicBucket(),
    PUBLIC_BROWSE_MANIFEST_KEY,
  );
  const manifest = manifestResult?.value ?? null;
  if (
    manifest?.version === 3 &&
    typeof manifest.generation === "string" &&
    isBrowseSnapshotKey(manifest.snapshotKey)
  ) {
    const committed = {
      activeSnapshotKey: manifest.snapshotKey,
      retainedSnapshotKeys: [
        manifest.snapshotKey,
        ...(manifest.retainedSnapshotKeys ?? []).filter(isBrowseSnapshotKey),
      ].filter((key, index, keys) => keys.indexOf(key) === index),
      manifestEtag: manifestResult!.etag,
      hasPrecomputedLists:
        Array.isArray(manifest.starred) && Array.isArray(manifest.relevant),
    };
    if (isBrowseCompactKey(manifest.compactKey)) {
      let compact: CompactBrowseIndex | null = null;
      try {
        compact = await readCompactSnapshot(
          manifest.compactKey,
          manifest.generation,
        );
      } catch (error) {
        if (!forWriting) throw error;
      }
      if (compact) return { source: compact, ...committed, hasCompact: true };
      if (!forWriting) {
        throw new BrowseIndexColumnsUnreadableError(
          manifest.generation,
          "missing",
        );
      }
    }
    const snapshot = await getGzipJsonObjectFn<BrowseIndexSnapshotPayload>(
      getPublicBucket(),
      manifest.snapshotKey,
    );
    if (
      snapshot?.version === 3 &&
      snapshot.generation === manifest.generation
    ) {
      return { source: snapshot.entries ?? [], ...committed };
    }

    console.error(
      JSON.stringify({
        event: "browse.index.snapshot_invalid",
        generation: manifest.generation,
      }),
    );
  }

  const compressed = await getGzipJsonObjectFn<LegacyBrowseIndexPayload>(
    getPublicBucket(),
    PUBLIC_BROWSE_INDEX_KEY,
  );
  const stored =
    compressed ??
    (await getJsonObjectFn<LegacyBrowseIndexPayload>(
      getPublicBucket(),
      LEGACY_PUBLIC_BROWSE_INDEX_KEY,
    ));

  if (!stored) {
    return null;
  }

  return {
    source:
      stored.version === 2
        ? (stored.entries ?? [])
        : normalizeBrowseIndexEntries(stored.entries ?? []),
    activeSnapshotKey: null,
    retainedSnapshotKeys: [],
    manifestEtag: manifestResult?.etag ?? null,
  };
}

async function writeBrowseIndex(
  params: {
    entries: BrowseIndexEntry[];
    retainedSnapshotKeys: string[];
    expectedManifestEtag: string | null;
  },
  dependencies: {
    putGzipJsonObjectFn?: PutGzipJsonObjectFn;
    putBinaryObjectFn?: PutBinaryObjectFn;
    deleteObjectFn?: DeleteObjectFn;
    now?: Date;
    generation?: string;
  } = {},
): Promise<BrowseIndexEntry[]> {
  const putGzipJsonObjectFn =
    dependencies.putGzipJsonObjectFn ?? putGzipJsonObject;
  const putBinaryObjectFn = dependencies.putBinaryObjectFn ?? putBinaryObject;
  const deleteObjectFn = dependencies.deleteObjectFn ?? deleteObject;
  const now = dependencies.now ?? new Date();
  const generation = dependencies.generation ?? randomUUID();
  const updatedAt = now.toISOString();
  const snapshotKey = createBrowseSnapshotKey(generation);
  const retainedSnapshotKeys = Array.from(
    new Set([snapshotKey, ...params.retainedSnapshotKeys]),
  ).slice(0, BROWSE_INDEX_RETAINED_SNAPSHOTS);
  const retainedSnapshotKeySet = new Set(retainedSnapshotKeys);
  const retiredSnapshotKeys = params.retainedSnapshotKeys.filter(
    (key) => !retainedSnapshotKeySet.has(key),
  );

  // The manifest is the atomic commit point. It is published only after the
  // full snapshot (both forms) exists and embeds the recent projection, so
  // readers cannot observe mismatched full and recent indexes. The columns
  // go first and are let go before the JSON is made, so the two never take
  // memory at once.
  const compactKey = compactKeyForSnapshot(snapshotKey);
  const { starred, relevant } = await writeCompactSnapshot(
    params.entries,
    generation,
    compactKey,
    putBinaryObjectFn,
  );
  await putGzipJsonObjectFn(getPublicBucket(), snapshotKey, {
    version: 3,
    generation,
    updatedAt,
    entries: params.entries,
  } satisfies BrowseIndexSnapshotPayload);
  const manifestCondition: ObjectWriteCondition = params.expectedManifestEtag
    ? { ifMatch: params.expectedManifestEtag }
    : { ifNoneMatch: true };
  await putGzipJsonObjectFn(
    getPublicBucket(),
    PUBLIC_BROWSE_MANIFEST_KEY,
    {
      version: 3,
      generation,
      updatedAt,
      snapshotKey,
      compactKey,
      retainedSnapshotKeys,
      total: params.entries.length,
      entries: params.entries.slice(0, RECENT_BROWSE_INDEX_SIZE),
      starred,
      relevant,
    } satisfies BrowseIndexManifestPayload,
    manifestCondition,
  );

  // A retired generation's columns go with it (an older one has none, and
  // deleting a missing object is not an error).
  await Promise.all(
    retiredSnapshotKeys
      .flatMap((key) => [key, compactKeyForSnapshot(key)])
      .map(async (retiredSnapshotKey) => {
        try {
          await deleteObjectFn(getPublicBucket(), retiredSnapshotKey);
        } catch (error) {
          console.warn(
            JSON.stringify({
              event: "browse.index.snapshot_cleanup_failed",
              snapshot_key: retiredSnapshotKey,
              error: error instanceof Error ? error.message : "Unknown error",
            }),
          );
        }
      }),
  );

  return params.entries;
}

/**
 * Writes the entries in columns and returns the manifest's first pages of
 * Most stars and Relevance, read off the orders the columns already hold
 * (the same lists `mostStarredBrowseEntries` and `mostRelevantBrowseEntries`
 * give). Nothing of the columns is kept.
 */
async function writeCompactSnapshot(
  entries: readonly BrowseIndexEntry[],
  generation: string,
  compactKey: string,
  putBinaryObjectFn: PutBinaryObjectFn,
): Promise<{ starred: BrowseIndexEntry[]; relevant: BrowseIndexEntry[] }> {
  const compact = buildCompactBrowseIndex(entries, generation);
  const gzipped = await gzipCompactBrowseIndex(compact);
  // Stored as gzip bytes, without a Content-Encoding (`getObjectStream`).
  await putBinaryObjectFn(
    getPublicBucket(),
    compactKey,
    Buffer.from(gzipped.buffer, gzipped.byteOffset, gzipped.byteLength),
    "application/gzip",
  );
  return {
    starred: compactTopEntries(
      compact,
      "stars_desc",
      STARRED_BROWSE_INDEX_SIZE,
    ),
    relevant: compactTopEntries(
      compact,
      "relevance",
      RELEVANT_BROWSE_INDEX_SIZE,
    ),
  };
}

async function materializePendingBrowseIndex(params: {
  generation: string;
  requireExistingIndex?: boolean;
  ensurePrecomputedLists?: boolean;
}): Promise<BrowseIndexEntry[]> {
  const [stored, pending] = await Promise.all([
    readStoredBrowseIndex(),
    readPendingBrowseIndexEntries(),
  ]);
  if (!stored && params.requireExistingIndex) {
    throw new BrowseIndexNotFoundError();
  }

  const storedEntries = stored ? entriesOf(stored.source) : [];
  const entries = stored?.activeSnapshotKey
    ? storedEntries
    : normalizeBrowseIndexEntries(storedEntries);
  let changed = false;
  for (const pendingEntry of pending) {
    changed = applyBrowseIndexEntry(entries, pendingEntry.entry) || changed;
  }

  // The drain also writes what a generation from before the manifest's lists
  // or the columns lacks (and columns that could not be read).
  const needsPrecomputedUpgrade =
    params.ensurePrecomputedLists === true &&
    (!stored?.hasPrecomputedLists || !stored.hasCompact);
  const materializedEntries =
    !stored?.activeSnapshotKey || changed || needsPrecomputedUpgrade
      ? await writeBrowseIndex(
          {
            entries,
            retainedSnapshotKeys: stored?.retainedSnapshotKeys ?? [],
            expectedManifestEtag: stored?.manifestEtag ?? null,
          },
          { generation: params.generation },
        )
      : entries;
  await acknowledgePendingBrowseIndexEntries(pending);
  return materializedEntries;
}

/**
 * Adds a repository to the browse index. On a Worker it is only queued:
 * rewriting the index (300k entries, the compact copy and the lists) takes
 * more memory than a 128 MB isolate has beside a diagram run, and one killed
 * mid-write holds the lock until it expires. The five-minute drain writes
 * the queue on a render container (BROWSE_INDEX_DRAIN_PATH), which has room.
 * Returns the entries written, or null when only queued.
 */
export async function upsertBrowseIndexEntry(
  entry: BrowseIndexEntry,
): Promise<BrowseIndexEntry[] | null> {
  const normalizedEntry = normalizeBrowseIndexEntry(entry);
  await enqueuePendingBrowseIndexEntry(normalizedEntry);
  if (cloudflareContext()) return null;
  let lastError: unknown;

  for (let attempt = 1; attempt <= BROWSE_INDEX_WRITE_ATTEMPTS; attempt++) {
    try {
      return await withDistributedLock({
        key: PUBLIC_BROWSE_INDEX_LOCK_KEY,
        ttlMs: BROWSE_INDEX_LOCK_TTL_MS,
        waitMs: BROWSE_INDEX_LOCK_WAIT_MS,
        callback: () =>
          materializePendingBrowseIndex({
            generation: randomUUID(),
            requireExistingIndex: true,
          }),
      });
    } catch (error) {
      lastError = error;
      if (attempt < BROWSE_INDEX_WRITE_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 100));
      }
    }
  }

  throw lastError;
}

/**
 * Takes a repository out of the browse index (an owner asked for its diagram
 * to be deleted). Returns whether it was listed.
 */
export async function removeBrowseIndexEntry(
  entry: Pick<BrowseIndexEntry, "username" | "repo">,
): Promise<boolean> {
  const repoKey = toRepoKey(entry);
  return withDistributedLock({
    key: PUBLIC_BROWSE_INDEX_LOCK_KEY,
    ttlMs: BROWSE_INDEX_LOCK_TTL_MS,
    waitMs: BROWSE_INDEX_LOCK_WAIT_MS,
    callback: async () => {
      await dropPendingBrowseIndexEntry(entry);
      const stored = await readStoredBrowseIndex();
      if (!stored) return false;
      const storedEntries = entriesOf(stored.source);
      const entries = storedEntries.filter(
        (candidate) => toRepoKey(candidate) !== repoKey,
      );
      if (entries.length === storedEntries.length) return false;
      await writeBrowseIndex({
        entries,
        retainedSnapshotKeys: stored.retainedSnapshotKeys,
        expectedManifestEtag: stored.manifestEtag,
      });
      return true;
    },
  });
}

/** What the back-fill learned about one repository from GitHub. */
export interface BrowseIndexLanguage {
  language: string | null;
  /** GitHub answers under another name: an old name of the repository. */
  renamed: boolean;
}

/**
 * Writes repositories' GitHub languages into the index (the one-off back-fill
 * for entries made before the index kept them; scripts/backfill-browse-
 * languages.ts). A language is only added where none is set, never removed;
 * the renamed mark follows what GitHub said. No entry is added or removed,
 * and the manifest is written conditionally under the index lock, so a
 * generation finishing meanwhile is never lost. Returns how many entries
 * changed.
 */
export async function applyBrowseIndexLanguages(
  languages: ReadonlyMap<string, BrowseIndexLanguage>,
): Promise<number> {
  return withDistributedLock({
    key: PUBLIC_BROWSE_INDEX_LOCK_KEY,
    ttlMs: BROWSE_INDEX_LOCK_TTL_MS,
    waitMs: BROWSE_INDEX_LOCK_WAIT_MS,
    callback: async () => {
      const stored = await readStoredBrowseIndex();
      if (!stored?.activeSnapshotKey) throw new BrowseIndexNotFoundError();
      let changed = 0;
      const entries = entriesOf(stored.source).map((entry) => {
        const learned = languages.get(toRepoKey(entry));
        if (!learned) return entry;
        const language =
          entry.language ?? normalizeLanguage(learned.language) ?? undefined;
        if (
          language === entry.language &&
          learned.renamed === (entry.renamed === true)
        ) {
          return entry;
        }
        changed++;
        const next: BrowseIndexEntry = { ...entry };
        if (language) next.language = language;
        if (learned.renamed) next.renamed = true;
        else delete next.renamed;
        return next;
      });
      if (changed > 0) {
        await writeBrowseIndex({
          entries,
          retainedSnapshotKeys: stored.retainedSnapshotKeys,
          expectedManifestEtag: stored.manifestEtag,
        });
      }
      return changed;
    },
  });
}

export async function drainPendingBrowseIndex(): Promise<number> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= BROWSE_INDEX_WRITE_ATTEMPTS; attempt++) {
    try {
      const entries = await withDistributedLock({
        key: PUBLIC_BROWSE_INDEX_LOCK_KEY,
        ttlMs: BROWSE_INDEX_LOCK_TTL_MS,
        waitMs: BROWSE_INDEX_LOCK_WAIT_MS,
        callback: () =>
          materializePendingBrowseIndex({
            generation: randomUUID(),
            requireExistingIndex: true,
            ensurePrecomputedLists: true,
          }),
      });
      return entries.length;
    } catch (error) {
      lastError = error;
      if (attempt < BROWSE_INDEX_WRITE_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 100));
      }
    }
  }

  throw lastError;
}

export async function getBrowsePage(
  query: BrowseQuery,
): Promise<BrowsePageResult> {
  const stored = await readStoredBrowseIndex({ forWriting: false });
  if (!stored) {
    throw new BrowseIndexNotFoundError();
  }

  return Array.isArray(stored.source)
    ? getBrowsePageFromEntries(stored.source, query)
    : getBrowsePageFromCompactIndex(stored.source, query);
}
