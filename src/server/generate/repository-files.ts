import { gitBlobHash, type GithubData, type SourceBlob } from "./github";
import type { RepositoryArchive } from "./repository-archive";
import {
  isManifestPath,
  MAX_SOURCE_FILE_BYTES,
  readingWorth,
} from "./repository-context";
import { readPackedFiles } from "./repository-pack";
import { readNotebook } from "./source-excerpt";
import { readSourceFiles } from "./source-read";

// Reads the code a diagram is drawn from, as much and as fast as GitHub gives it:
// the whole archive when it is here in time, otherwise the files most worth
// reading in one request, otherwise the best few one by one.

// How long the archive may keep coming once GitHub has listed the tree. Reading
// files one by one instead takes longer than this.
const ARCHIVE_LIMIT_MS = 1_200;
// Read one by one when the archive did not bring them: the best by name, and
// the largest, since a name says nothing about most of those.
const NAMED_FILES = 16;
const LARGEST_FILES = 12;
// Asked for in one request when the archive will take too long.
const PACKED_FILES = 3_000;
const PACKED_BYTES = 8_000_000;
// From the start, and only while the files are also being read one by one.
const PACK_LIMIT_MS = 2_400;
function within<T>(
  promise: Promise<T>,
  milliseconds: number,
  late: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(late), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

// A smaller one may still arrive whole, and stands in when the request fails.
const LARGE_REPOSITORY_BYTES = 40_000_000;

/** Whether a large archive will take longer than it is given, by how far it is. */
function isFarFromDone(
  archive: RepositoryArchive,
  blobs: ReadonlyMap<string, SourceBlob>,
): boolean {
  let all = 0;
  for (const { size } of blobs.values()) all += size;
  let passed = 0;
  for (const { size } of archive.entries) passed += size;
  const elapsed = Date.now() - archive.startedAt;
  return (
    all > LARGE_REPOSITORY_BYTES &&
    elapsed * (all - passed) > ARCHIVE_LIMIT_MS * passed
  );
}

/** The files most worth reading, in one request, by the hashes in the listing. */
async function readChosenFiles(params: {
  username: string;
  repo: string;
  blobs: ReadonlyMap<string, SourceBlob>;
  isSource: (path: string) => boolean;
  signal: AbortSignal;
}): Promise<Map<string, Uint8Array> | null> {
  let bytes = 0;
  const wanted = [...params.blobs]
    .flatMap(([path, { sha, size }]) => {
      const worth = params.isSource(path) ? readingWorth(path, size) : 0;
      return worth > 0 ? [{ path, sha, size, worth }] : [];
    })
    .sort((a, b) => b.worth - a.worth || (a.path < b.path ? -1 : 1))
    .slice(0, PACKED_FILES)
    .filter(({ size }) => {
      if (bytes + size > PACKED_BYTES) return false;
      bytes += size;
      return true;
    });
  const found = await readPackedFiles({
    ...params,
    hashes: wanted.map(({ sha }) => sha),
    hashOf: gitBlobHash,
    // A notebook may be larger than other files, and one too large for the
    // limit costs all the others.
    maxFileBytes: Math.max(
      MAX_SOURCE_FILE_BYTES,
      ...wanted.map(({ size }) => size),
    ),
  });
  if (!found?.size) return null;
  return new Map(
    wanted.flatMap(({ path, sha }) => {
      const content = found.get(sha);
      return content ? [[path, content] as const] : [];
    }),
  );
}

/** What comes first of two that may each come to nothing. */
function firstFound<T>(
  one: Promise<T | null>,
  other: Promise<T | null>,
): Promise<T | null> {
  return Promise.race([
    one.then((found) => found ?? other),
    other.then((found) => found ?? one),
  ]);
}

interface ReadingParams {
  username: string;
  repo: string;
  githubData: GithubData;
  /** Source files, the best first, judged by their names. */
  byName: readonly string[];
  isSource: (path: string) => boolean;
  githubPat?: string;
  signal?: AbortSignal;
  /** Nobody is waiting for this one: how long both ways may take instead. */
  patienceMs?: number;
}

export async function readRepositoryFiles(
  params: ReadingParams,
): Promise<{ texts: Map<string, string>; unavailableCount: number }> {
  const { githubData, isSource } = params;
  const { archive, sourceBlobs } = githubData;
  const archiveLimit = params.patienceMs ?? ARCHIVE_LIMIT_MS;
  const packLimit = params.patienceMs ?? PACK_LIMIT_MS;
  if (!archive) {
    const { files, missed } = await readOneByOne({ ...params, has: new Map() });
    return { texts: files, unavailableCount: missed };
  }
  const asked = new AbortController();
  const signal = params.signal
    ? AbortSignal.any([params.signal, asked.signal])
    : asked.signal;
  try {
    let chosen: Promise<Map<string, Uint8Array> | null> = Promise.resolve(null);
    const isHere = await within(archive.done, 0, false);
    // Asked for without credentials, which a private repository would refuse.
    if (sourceBlobs && !isHere && !githubData.isPrivate) {
      // A huge one is not worth its memory: it comes in alphabetical order.
      if (isFarFromDone(archive, sourceBlobs)) {
        archive.stop();
        archive.files.clear();
      }
      chosen = readChosenFiles({
        ...params,
        blobs: sourceBlobs,
        signal,
      }).catch(() => null);
    }
    const everything = archive.done.then((done) =>
      done ? archive.files : null,
    );
    const either = firstFound(everything, chosen);
    let found = await within(either, archiveLimit, null);
    let few: Awaited<ReturnType<typeof readOneByOne>> | null = null;
    if (!found) {
      // Started beside it, so that a slow answer costs no time.
      const reading = readOneByOne({
        ...params,
        signal,
        has: archive.files,
      }).catch(() => null);
      found = await within(either, packLimit - archiveLimit, null);
      few = found ? null : await reading;
    }
    params.signal?.throwIfAborted();
    const texts = new Map(few?.files);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const files = found ?? archive.files;
    for (const [path, bytes] of files) {
      // Never held twice, as bytes and as text: a run shares 128 MB.
      files.delete(path);
      // Another size is another version than the listing's.
      if (!isSource(path) || sourceBlobs?.get(path)?.size !== bytes.length)
        continue;
      if (bytes.includes(0)) continue;
      try {
        const text = decoder.decode(bytes);
        texts.set(path, /\.ipynb$/i.test(path) ? readNotebook(text) : text);
      } catch {
        // Not text, or a broken notebook.
      }
    }
    return { texts, unavailableCount: few?.missed ?? 0 };
  } finally {
    // With a word for a reason, as in repository-archive.ts.
    asked.abort("enough was read");
    archive.stop();
    archive.files.clear();
  }
}

/** The best files by name and the largest, except those that are here. */
async function readOneByOne(
  params: ReadingParams & { has: ReadonlyMap<string, unknown> },
): Promise<{ files: Map<string, string>; missed: number }> {
  const largest = [...(params.githubData.sourceBlobs ?? [])]
    .filter(([path]) => params.isSource(path) && !isManifestPath(path))
    .sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1))
    .slice(0, LARGEST_FILES)
    .map(([path]) => path);
  const wanted = [
    ...new Set([...params.byName.slice(0, NAMED_FILES), ...largest]),
  ].filter((path) => !params.has.has(path));
  const files = wanted.length
    ? await readSourceFiles({
        ...params,
        paths: wanted,
        needed: new Set(wanted.slice(0, 12)),
      })
    : new Map<string, string>();
  return { files, missed: wanted.length - files.size };
}
