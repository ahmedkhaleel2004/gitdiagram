import { createHash } from "node:crypto";

import {
  getGitHubApiHeaders,
  hasUnthrottledGitHubCredential,
  noteGitHubRateLimit,
} from "../github-auth";
import { GitHubRequestError } from "./github-errors";
import { publicArchiveMetadata } from "./public-archive-metadata";
import {
  startRepositoryArchive,
  type ArchiveWorth,
  type RepositoryArchive,
} from "./repository-archive";
import { isManifestPath, readingRules } from "./repository-context";
import { isWithinLimits, logLeftOut, type LeftOut } from "./repository-shape";

interface GitHubRepoResponse {
  full_name?: string;
  default_branch?: string;
  private?: boolean;
  stargazers_count?: number;
  description?: string | null;
  language?: string | null;
  topics?: unknown;
}

interface GitHubTreeItem {
  path?: unknown;
  type?: unknown;
  sha?: unknown;
  size?: unknown;
  mode?: unknown;
}

interface GitHubTreeResponse {
  tree?: GitHubTreeItem[];
  truncated?: boolean;
}

interface GitHubReadmeResponse {
  content?: unknown;
  encoding?: unknown;
  size?: unknown;
}

export interface SourceBlob {
  sha: string;
  size: number;
}

export interface GithubData {
  defaultBranch: string;
  fileTree: string;
  readme: string;
  isPrivate: boolean;
  /** Metadata/tree were authorized as public after a stale caller token failed. */
  usedPublicFallback?: boolean;
  stargazerCount: number | null;
  /** "owner/Repo" as GitHub spells it (the new name, when renamed). */
  fullName?: string;
  /** Display metadata from the same repository read; absent when unset. */
  description?: string;
  language?: string;
  topics?: string[];
  pathTypes: ReadonlyMap<string, RepositoryPathType>;
  sourceBlobs?: ReadonlyMap<string, SourceBlob>;
  /** GitHub listed only part of the tree (over 100,000 entries or 7 MB). */
  treeTruncated?: boolean;
  /** What the limits on paths left out, when they did. */
  leftOut?: LeftOut;
  /** The whole repository in one download, perhaps still arriving. */
  archive?: RepositoryArchive;
}

/** How much each file is worth keeping from the archive. Without it, none is downloaded. */
export interface GithubReadOptions {
  keepFromArchive?: ArchiveWorth;
}

export type RepositoryPathType = "blob" | "tree";

export const REPOSITORY_TOO_LARGE_ERROR =
  "Repository is too large for analysis. Try a smaller repo.";
// Messages this module authors itself. They describe the caller's own request
// and carry no upstream response text, so `normalizeGenerationError` is willing
// to show them verbatim.
const GITHUB_REQUEST_TIMEOUT_ERROR = "GitHub request timed out. Please retry.";
export const REPOSITORY_NOT_FOUND_ERROR = "Repository not found.";
const FILE_TREE_UNAVAILABLE_ERROR = "Could not fetch repository file tree.";
export const EMPTY_REPOSITORY_ERROR =
  "Could not fetch repository file tree. Repository might be empty or inaccessible.";
function buildGithubRequestFailedError(status: number): string {
  return `GitHub request failed (${status}). Please retry.`;
}
export const PRIVATE_REPOSITORY_AUTH_REQUIRED_ERROR =
  "A GitHub token is required to analyze a private repository.";
export const MAX_README_BYTES = 750_000;
export const GITHUB_REQUEST_TIMEOUT_MS = 30_000;
const MAX_PUBLIC_TREE_CACHE_ENTRIES = 8;
const MAX_PUBLIC_TREE_CACHE_CHARACTERS = 4_000_000;
// A partial listing can leave whole top-level folders out. Each missing one
// costs a small non-recursive request, so only this many are filled in.
const MAX_MISSING_TOP_LEVEL_FETCHES = 8;
const GIT_SHA = /^[a-f0-9]{40,64}$/;

interface PublicTreeCacheEntry {
  etag: string;
  fileTree: string;
  pathTypes: ReadonlyMap<string, RepositoryPathType>;
  sourceBlobs?: ReadonlyMap<string, SourceBlob>;
  treeTruncated: boolean;
  readmeBlob?: ReadmeBlob;
  leftOut?: LeftOut;
  characters: number;
}

interface ReadmeBlob extends SourceBlob {
  path: string;
}

type JsonFetchResult<T> =
  { notModified: true } | { notModified: false; value: T; etag: string | null };

// Fluid instances can reuse unchanged public trees without retaining private
// repository data. Every reuse is revalidated with GitHub, so repository
// changes remain visible immediately while 304 responses avoid the largest
// response body and JSON parse in the ingestion path.
const publicTreeCache = new Map<string, PublicTreeCacheEntry>();
let publicTreeCacheCharacters = 0;

function deletePublicTreeCacheEntry(key: string): void {
  const entry = publicTreeCache.get(key);
  if (entry && publicTreeCache.delete(key)) {
    publicTreeCacheCharacters -= entry.characters;
  }
}

// Directory segments are matched anywhere in the path.
const EXCLUDED_DIRECTORY_SEGMENTS = [
  "node_modules",
  "vendor",
  "venv",
  "__pycache__",
  ".cache",
  ".tmp",
  ".vscode",
  ".idea",
];

// Suffixes are matched against the end of the path only. Substring matching
// here silently drops real source files: ".ico" appears inside "ui.icons.ts",
// ".so" inside "data.source.ts", and ".class" inside "model.classifier.py".
const EXCLUDED_SUFFIXES = [
  ".pyc",
  ".pyo",
  ".pyd",
  ".so",
  ".dll",
  ".class",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".ico",
  ".svg",
  ".ttf",
  ".woff",
  ".woff2",
  ".webp",
  ".log",
  "yarn.lock",
  "poetry.lock",
];

// Minified bundles carry no architectural signal regardless of extension.
const MINIFIED_INFIX = ".min.";

function shouldIncludeFile(path: string): boolean {
  const lowerPath = path.toLowerCase();

  if (lowerPath.includes(MINIFIED_INFIX)) {
    return false;
  }

  if (EXCLUDED_SUFFIXES.some((suffix) => lowerPath.endsWith(suffix))) {
    return false;
  }

  return !lowerPath
    .split("/")
    .some((segment) => EXCLUDED_DIRECTORY_SEGMENTS.includes(segment));
}

async function fetchJsonResult<T>(
  url: string,
  headers: HeadersInit,
  notFoundMessage: string,
  signal?: AbortSignal,
  {
    ifNoneMatch,
    conflictMessage,
    retryUnavailable,
  }: {
    ifNoneMatch?: string;
    conflictMessage?: string;
    retryUnavailable?: boolean;
  } = {},
): Promise<JsonFetchResult<T>> {
  const timeoutSignal = AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS);
  const requestHeaders = new Headers(headers);
  if (ifNoneMatch) {
    requestHeaders.set("If-None-Match", ifNoneMatch);
  }
  let response: Response;
  try {
    const deadline = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;
    const read = () =>
      fetch(url, {
        headers: requestHeaders,
        cache: "no-store",
        signal: deadline,
      });
    response = await read();
    // Metadata gates even a complete archive. Give a transient GitHub 503
    // one more chance on the same credential and within the original timeout.
    if (
      retryUnavailable &&
      response.status === 503 &&
      !response.headers.has("retry-after") &&
      response.headers.get("x-ratelimit-remaining") !== "0"
    ) {
      await response.body?.cancel();
      deadline.throwIfAborted();
      console.warn(
        JSON.stringify({
          event: "generate.github.retry_unavailable",
          request_id: response.headers.get("x-github-request-id"),
        }),
      );
      await new Promise((resolve) =>
        setTimeout(resolve, 500 + Math.random() * 500),
      );
      deadline.throwIfAborted();
      response = await read();
    }
  } catch (error) {
    if (timeoutSignal.aborted && !signal?.aborted) {
      throw new Error(GITHUB_REQUEST_TIMEOUT_ERROR);
    }
    throw error;
  }

  noteGitHubRateLimit(requestHeaders, response);

  if (response.status === 304 && ifNoneMatch) {
    return { notModified: true };
  }

  if (response.status === 404) {
    throw new GitHubRequestError(notFoundMessage, 404);
  }

  // GitHub answers 409 ("Git Repository is empty.") for zero-commit repos on
  // the trees endpoint — a permanent condition, not a transient failure.
  if (response.status === 409 && conflictMessage) {
    throw new Error(conflictMessage);
  }

  if (!response.ok) {
    // GitHub's error body describes *our* credential when the server key is the
    // one being rejected or throttled, and this message reaches the client and
    // the persisted audit. Keep the body in the server log only.
    console.error(
      JSON.stringify({
        event: "generate.github.request_failed",
        status: response.status,
        request_id: response.headers.get("x-github-request-id"),
        rate_limit_remaining: response.headers.get("x-ratelimit-remaining"),
        rate_limit_reset: response.headers.get("x-ratelimit-reset"),
        retry_after: response.headers.get("retry-after"),
        body: (await response.text()).slice(0, 500),
      }),
    );
    throw new GitHubRequestError(
      buildGithubRequestFailedError(response.status),
      response.status,
      response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.has("retry-after"),
    );
  }

  return {
    notModified: false,
    value: (await response.json()) as T,
    etag: response.headers.get("etag"),
  };
}

async function fetchJson<T>(
  url: string,
  headers: HeadersInit,
  notFoundMessage: string,
  signal?: AbortSignal,
  options?: { retryUnavailable: boolean },
): Promise<T> {
  const result = await fetchJsonResult<T>(
    url,
    headers,
    notFoundMessage,
    signal,
    options,
  );
  if (result.notModified) {
    throw new Error("GitHub returned an unexpected not-modified response.");
  }
  return result.value;
}

async function getRepoMetadata(
  username: string,
  repo: string,
  headers: HeadersInit,
  signal?: AbortSignal,
): Promise<
  Pick<
    GithubData,
    | "defaultBranch"
    | "isPrivate"
    | "stargazerCount"
    | "fullName"
    | "description"
    | "language"
    | "topics"
  >
> {
  const data = await fetchJson<GitHubRepoResponse>(
    `https://api.github.com/repos/${username}/${repo}`,
    headers,
    REPOSITORY_NOT_FOUND_ERROR,
    signal,
    { retryUnavailable: true },
  );

  return {
    defaultBranch: data.default_branch || "main",
    isPrivate: Boolean(data.private),
    stargazerCount:
      typeof data.stargazers_count === "number" ? data.stargazers_count : null,
    fullName: data.full_name || undefined,
    description: data.description || undefined,
    language: data.language || undefined,
    topics: Array.isArray(data.topics)
      ? data.topics.filter((topic) => typeof topic === "string")
      : undefined,
  };
}

/**
 * Top-level entries a partial recursive listing left out, and one level of
 * each top-level folder it has nothing under, read non-recursively. Best
 * effort: a failed read only leaves the listing as GitHub returned it.
 */
async function getMissingTopLevelEntries(
  username: string,
  repo: string,
  branch: string,
  listed: readonly GitHubTreeItem[],
  headers: HeadersInit,
  signal?: AbortSignal,
): Promise<GitHubTreeItem[]> {
  const readTree = async (treeish: string) =>
    (
      await fetchJson<GitHubTreeResponse>(
        `https://api.github.com/repos/${username}/${repo}/git/trees/${encodeURIComponent(treeish)}`,
        headers,
        FILE_TREE_UNAVAILABLE_ERROR,
        signal,
      )
    ).tree ?? [];
  try {
    const paths = new Set<string>();
    const coveredFolders = new Set<string>();
    for (const item of listed) {
      if (typeof item.path !== "string") continue;
      paths.add(item.path);
      const slash = item.path.indexOf("/");
      if (slash > 0) coveredFolders.add(item.path.slice(0, slash));
    }
    const root = await readTree(branch);
    const missingFolders = root
      .filter(
        (item): item is GitHubTreeItem & { path: string; sha: string } =>
          item.type === "tree" &&
          typeof item.path === "string" &&
          typeof item.sha === "string" &&
          GIT_SHA.test(item.sha) &&
          !coveredFolders.has(item.path),
      )
      .slice(0, MAX_MISSING_TOP_LEVEL_FETCHES);
    const children = await Promise.all(
      missingFolders.map(async (folder) =>
        (await readTree(folder.sha).catch(() => [])).flatMap((item) =>
          typeof item.path === "string"
            ? [{ ...item, path: `${folder.path}/${item.path}` }]
            : [],
        ),
      ),
    );
    return [
      ...root.filter(
        (item) => typeof item.path === "string" && !paths.has(item.path),
      ),
      ...children.flat().filter((item) => !paths.has(item.path)),
    ];
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  }
}

function hasSource(pathTypes: GithubData["pathTypes"]): boolean {
  const { isSource } = readingRules(pathTypes);
  for (const [path, type] of pathTypes)
    if (type === "blob" && isSource(path) && !isManifestPath(path)) return true;
  return false;
}

interface TreeIndex {
  fileTree: string;
  pathTypes: ReadonlyMap<string, RepositoryPathType>;
  sourceBlobs: ReadonlyMap<string, SourceBlob>;
  readmeBlob?: ReadmeBlob;
  leftOut?: LeftOut;
}

/**
 * Null when there is nothing to draw: an empty listing, or one whose source is
 * all over the limits.
 */
function indexTree(
  items: readonly GitHubTreeItem[],
  leftOut: LeftOut = { longPaths: 0, deepPaths: 0 },
): TreeIndex | null {
  const paths: string[] = [];
  const pathTypes = new Map<string, RepositoryPathType>();
  const sourceBlobs = new Map<string, SourceBlob>();
  for (const item of items) {
    if (
      typeof item.path === "string" &&
      isWithinLimits(item.path, leftOut) &&
      shouldIncludeFile(item.path)
    ) {
      paths.push(item.path);
      if (item.type === "blob" || item.type === "tree") {
        pathTypes.set(item.path, item.type);
        if (
          item.type === "blob" &&
          (item.mode === "100644" || item.mode === "100755") &&
          typeof item.sha === "string" &&
          GIT_SHA.test(item.sha) &&
          typeof item.size === "number" &&
          item.size >= 0
        ) {
          sourceBlobs.set(item.path, { sha: item.sha, size: item.size });
        }
      }
    }
  }

  const isCut = leftOut.longPaths + leftOut.deepPaths > 0;
  if (!paths.length || (isCut && !hasSource(pathTypes))) return null;

  return {
    fileTree: paths.join("\n"),
    pathTypes,
    sourceBlobs,
    readmeBlob: findReadmeBlob(items),
    ...(isCut ? { leftOut } : {}),
  };
}

async function getFileTree(
  username: string,
  repo: string,
  branch: string,
  headers: HeadersInit,
  usePublicConditionalCache: boolean,
  signal?: AbortSignal,
): Promise<{
  fileTree: string;
  pathTypes: ReadonlyMap<string, RepositoryPathType>;
  sourceBlobs?: ReadonlyMap<string, SourceBlob>;
  treeTruncated: boolean;
  readmeBlob?: ReadmeBlob;
  leftOut?: LeftOut;
}> {
  // Branch names may contain URL-significant characters ("#", "?", …).
  // encodeURIComponent also encodes "/" as %2F, which the trees API accepts
  // in the {tree_sha} position; plain branch names are unchanged.
  const url = `https://api.github.com/repos/${username}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const cached = usePublicConditionalCache
    ? publicTreeCache.get(url)
    : undefined;
  if (cached) {
    publicTreeCache.delete(url);
    publicTreeCache.set(url, cached);
  }
  const result = await fetchJsonResult<GitHubTreeResponse>(
    url,
    headers,
    FILE_TREE_UNAVAILABLE_ERROR,
    signal,
    { ifNoneMatch: cached?.etag, conflictMessage: EMPTY_REPOSITORY_ERROR },
  ).catch(async (error: unknown): Promise<never> => {
    if (!(error instanceof GitHubRequestError) || error.status !== 404)
      throw error;

    // A commit with an empty root can return 404 from Trees even when
    // other branches have files. Only an explicit empty listing proves it.
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(5_000);
    const root = await fetchJson<unknown>(
      `https://api.github.com/repos/${username}/${repo}/contents?ref=${encodeURIComponent(branch)}`,
      headers,
      FILE_TREE_UNAVAILABLE_ERROR,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    ).catch(() => null);
    signal?.throwIfAborted();
    if (Array.isArray(root) && root.length === 0)
      throw new Error(EMPTY_REPOSITORY_ERROR);
    throw error;
  });
  if (result.notModified && cached) {
    return {
      fileTree: cached.fileTree,
      pathTypes: cached.pathTypes,
      sourceBlobs: cached.sourceBlobs,
      treeTruncated: cached.treeTruncated,
      readmeBlob: cached.readmeBlob,
      leftOut: cached.leftOut,
    };
  }
  if (result.notModified) {
    throw new Error("GitHub returned an unexpected not-modified response.");
  }
  const data = result.value;

  // GitHub returns a partial listing above 100,000 entries or 7 MB. The model
  // only sees a bounded excerpt of the tree anyway, so a partial listing still
  // makes a diagram; links to paths it omits are dropped during validation.
  // Top-level folders it left out entirely are read one level deep, so no
  // subsystem is missing from the excerpt, and the truncation is reported.
  const treeTruncated = data.truncated === true;
  const listed = data.tree ?? [];
  const items = treeTruncated
    ? [
        ...listed,
        ...(await getMissingTopLevelEntries(
          username,
          repo,
          branch,
          listed,
          headers,
          signal,
        )),
      ]
    : listed;
  if (treeTruncated) {
    console.info(
      JSON.stringify({
        event: "generate.github.tree_truncated",
        listed_entries: listed.length,
        added_entries: items.length - listed.length,
      }),
    );
  }
  const cut: LeftOut = { longPaths: 0, deepPaths: 0 };
  const index = indexTree(items, cut);
  if (!index) {
    logLeftOut(cut);
    throw new Error(EMPTY_REPOSITORY_ERROR);
  }
  const { fileTree, pathTypes, sourceBlobs, readmeBlob, leftOut } = index;

  if (usePublicConditionalCache) {
    deletePublicTreeCacheEntry(url);
    if (result.etag && fileTree.length <= MAX_PUBLIC_TREE_CACHE_CHARACTERS) {
      while (
        publicTreeCache.size >= MAX_PUBLIC_TREE_CACHE_ENTRIES ||
        publicTreeCacheCharacters + fileTree.length >
          MAX_PUBLIC_TREE_CACHE_CHARACTERS
      ) {
        const oldestKey = publicTreeCache.keys().next().value;
        if (typeof oldestKey !== "string") {
          break;
        }
        deletePublicTreeCacheEntry(oldestKey);
      }
      publicTreeCache.set(url, {
        etag: result.etag,
        fileTree,
        pathTypes,
        sourceBlobs,
        treeTruncated,
        readmeBlob,
        leftOut,
        characters: fileTree.length,
      });
      publicTreeCacheCharacters += fileTree.length;
    }
  }

  return {
    fileTree,
    pathTypes,
    sourceBlobs,
    treeTruncated,
    readmeBlob,
    leftOut,
  };
}

class MissingReadmeError extends Error {}

/** The hash Git gives a file, by which a tree listing names it. */
export function gitBlobHash(
  bytes: Uint8Array,
  algorithm: "sha1" | "sha256" = "sha1",
): string {
  return createHash(algorithm)
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

/** Whether `bytes` are exactly the Git blob `sha` (SHA-1 or SHA-256 repos). */
export function matchesGitBlob(bytes: Uint8Array, sha: string): boolean {
  return gitBlobHash(bytes, sha.length === 64 ? "sha256" : "sha1") === sha;
}

// GitHub shows the README from .github/, then the root, then docs/.
const README_FOLDERS = [".github/", "", "docs/"];
const README_NAME = /^readme(?:\.([a-z0-9]+))?$/iu;
const README_EXTENSION_ORDER = ["md", "markdown", "", "rst", "txt"];

/**
 * The README GitHub's readme endpoint would pick, from the tree listing, so
 * a public one is read from GitHub's file host instead of the rate-limited
 * API. Undefined when unsure: the API is asked then.
 */
function findReadmeBlob(
  items: readonly GitHubTreeItem[],
): ReadmeBlob | undefined {
  for (const folder of README_FOLDERS) {
    const candidates: { blob: ReadmeBlob; rank: number }[] = [];
    for (const item of items) {
      if (
        typeof item.path !== "string" ||
        !item.path.startsWith(folder) ||
        item.path.slice(folder.length).includes("/")
      )
        continue;
      const match = README_NAME.exec(item.path.slice(folder.length));
      if (!match) continue;
      // Anything else named README here (a symlink, a folder, a file the
      // listing describes oddly) leaves the choice to GitHub.
      if (
        item.type !== "blob" ||
        (item.mode !== "100644" && item.mode !== "100755") ||
        typeof item.sha !== "string" ||
        !GIT_SHA.test(item.sha) ||
        typeof item.size !== "number" ||
        item.size < 0
      )
        return undefined;
      const extension = match[1]?.toLowerCase() ?? "";
      const known = README_EXTENSION_ORDER.indexOf(extension);
      candidates.push({
        blob: { path: item.path, sha: item.sha, size: item.size },
        rank: known === -1 ? README_EXTENSION_ORDER.length : known,
      });
    }
    if (!candidates.length) continue;
    candidates.sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.blob.path < b.blob.path ? -1 : a.blob.path > b.blob.path ? 1 : 0),
    );
    // Two READMEs of the same kind: GitHub's pick is not knowable here.
    if (candidates[1] && candidates[1].rank === candidates[0]!.rank)
      return undefined;
    return candidates[0]!.blob;
  }
  return undefined;
}

/** The body, or null when it is longer than `limit` bytes. */
async function readAtMost(
  response: Response,
  limit: number,
): Promise<Uint8Array | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks);
}

/**
 * A public README from GitHub's file host, which no API limit applies to.
 * Checked against the blob hash from the same tree listing, so a branch that
 * moved in between cannot mix versions. Null means "ask the API instead".
 */
async function readPublicReadme(
  username: string,
  repo: string,
  branch: string,
  blob: ReadmeBlob,
  signal?: AbortSignal,
): Promise<string | null> {
  if (blob.size > MAX_README_BYTES) {
    throw new Error(REPOSITORY_TOO_LARGE_ERROR);
  }
  const url = `https://raw.githubusercontent.com/${encodeURIComponent(username)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${blob.path.split("/").map(encodeURIComponent).join("/")}`;
  const timeoutSignal = AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readAtMost(response, blob.size);
    if (!bytes || !matchesGitBlob(bytes, blob.sha)) return null;
    return Buffer.from(bytes).toString("utf-8");
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.message === REPOSITORY_TOO_LARGE_ERROR)
      throw error;
    return null;
  }
}

const MISSING_README_MESSAGE = "No README found for the specified repository.";

async function getReadme(
  username: string,
  repo: string,
  headers: HeadersInit,
  signal?: AbortSignal,
): Promise<string> {
  let data: GitHubReadmeResponse;
  try {
    data = await fetchJson<GitHubReadmeResponse>(
      `https://api.github.com/repos/${username}/${repo}/readme`,
      headers,
      MISSING_README_MESSAGE,
      signal,
    );
  } catch (error) {
    if (error instanceof Error && error.message === MISSING_README_MESSAGE) {
      throw new MissingReadmeError(MISSING_README_MESSAGE);
    }
    throw error;
  }

  if (typeof data.size === "number" && data.size > MAX_README_BYTES) {
    throw new Error(REPOSITORY_TOO_LARGE_ERROR);
  }

  if (typeof data.content !== "string" || !data.content) {
    throw new MissingReadmeError(MISSING_README_MESSAGE);
  }

  // GitHub's contents API returns base64 with line breaks. Bound the encoded
  // payload too, so malformed metadata cannot bypass the decoded byte limit.
  if (data.content.length > MAX_README_BYTES * 2) {
    throw new Error(REPOSITORY_TOO_LARGE_ERROR);
  }

  let readme: string;
  if (data.encoding === "base64") {
    readme = Buffer.from(data.content, "base64").toString("utf-8");
  } else {
    readme = data.content;
  }

  if (Buffer.byteLength(readme, "utf-8") > MAX_README_BYTES) {
    throw new Error(REPOSITORY_TOO_LARGE_ERROR);
  }

  return readme;
}

// The archive names no blob hashes; nothing it brought is read a second time.
const ARCHIVED_SHA = "0".repeat(40);
const ARCHIVE_RESCUE_MS = 3_000;

/**
 * The tree and README of a repository whose archive has arrived whole. Null
 * when it did not: then GitHub's API lists the tree. Paths an author keeps out
 * of archives (`export-ignore`: tests, CI) are not part of the product.
 */
async function readArchive(
  archive: RepositoryArchive,
): Promise<(TreeIndex & { readme: string | null }) | null> {
  if (!(await archive.done) || !archive.entries.length) return null;
  const items = archive.entries.map(({ path, type, size }) => ({
    path,
    type,
    size,
    mode: "100644",
    sha: ARCHIVED_SHA,
  }));
  // Nothing in it to draw: the API says why.
  const index = indexTree(items, archive.leftOut);
  if (!index) return null;
  try {
    const readme = index.readmeBlob && archive.files.get(index.readmeBlob.path);
    // Indexed: up to 100,000 of them, for the rest of the run, were waste.
    archive.entries.length = 0;
    return {
      ...index,
      readme: readme ? Buffer.from(readme).toString("utf-8") : null,
    };
  } catch {
    // Nothing in it to draw: the API says why.
    return null;
  }
}

async function fetchGithubData(
  username: string,
  repo: string,
  githubPat: string | undefined,
  signal: AbortSignal | undefined,
  options: GithubReadOptions,
): Promise<GithubData> {
  const hasCallerGithubPat = Boolean(githubPat?.trim());
  const worthOf = options.keepFromArchive;
  // Asked for without credentials, so only a public repository answers. It is
  // often here before GitHub has said what the default branch is called.
  let archive = worthOf
    ? startRepositoryArchive({ username, repo, worthOf, signal })
    : undefined;
  let headers: HeadersInit;
  let metadata: Awaited<ReturnType<typeof getRepoMetadata>>;
  try {
    headers = await getGitHubApiHeaders({ githubPat });
    metadata = await getRepoMetadata(username, repo, headers, signal).catch(
      async (error: unknown) => {
        if (
          hasCallerGithubPat ||
          !archive ||
          !(error instanceof GitHubRequestError) ||
          error.status !== 503 ||
          error.rateLimited ||
          signal?.aborted
        )
          throw error;
        const recovered = await publicArchiveMetadata(
          username,
          repo,
          archive,
          headers,
          signal,
        ).catch(() => null);
        signal?.throwIfAborted();
        if (!recovered) throw error;
        console.info(
          JSON.stringify({
            event: "generate.github.archive_metadata_recovered",
          }),
        );
        return recovered;
      },
    );
  } catch (error) {
    archive?.stop();
    throw error;
  }
  const { defaultBranch, isPrivate } = metadata;
  if (isPrivate) archive?.stop();

  // GitHub App installation tokens and the server PAT pool may be able to read
  // private repositories. They improve public API rate limits, but they must
  // never become authorization for an anonymous caller.
  if (isPrivate && !hasCallerGithubPat) {
    throw new Error(PRIVATE_REPOSITORY_AUTH_REQUIRED_ERROR);
  }
  if (isPrivate && worthOf)
    archive = startRepositoryArchive({
      username,
      repo,
      headers,
      worthOf,
      signal,
    });

  const listing = new AbortController();
  const listTree = () => {
    const treeSignal = signal
      ? AbortSignal.any([signal, listing.signal])
      : listing.signal;
    const treeRead = getFileTree(
      username,
      repo,
      defaultBranch,
      headers,
      !hasCallerGithubPat && !isPrivate,
      treeSignal,
    );
    // A public README comes from the file host the tree names, which saves one
    // of the three rate-limited API calls every diagram makes. Private ones,
    // and any the listing leaves unclear, are read through the API as before.
    const readmeRead = isPrivate
      ? getReadme(username, repo, headers, treeSignal)
      : treeRead.then(async (tree) => {
          const fromFileHost = tree.readmeBlob
            ? await readPublicReadme(
                username,
                repo,
                defaultBranch,
                tree.readmeBlob,
                treeSignal,
              )
            : null;
          return fromFileHost ?? getReadme(username, repo, headers, treeSignal);
        });
    return Promise.all([
      treeRead,
      readmeRead.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
    ]);
  };

  const whole = archive ? readArchive(archive) : Promise.resolve(null);
  // One that is already here needs no listing: that saves an API call.
  let archived = await Promise.race([
    whole,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 0)),
  ]);
  if (!archived) {
    const listed = listTree();
    // Whichever comes first. When GitHub's API refuses the listing, the
    // archive may still bring everything.
    archived = await Promise.race([
      whole.then((found) => found ?? listed.then(() => null)),
      listed.then(
        () => null,
        async (error: unknown) => {
          const found = await Promise.race([
            whole,
            new Promise<null>((resolve) =>
              setTimeout(() => resolve(null), ARCHIVE_RESCUE_MS),
            ),
          ]);
          if (found && !signal?.aborted) return found;
          archive?.stop();
          throw error;
        },
      ),
    ]);
    if (!archived) {
      const [tree, readmeResult] = await listed;
      // A repository without a README is still perfectly diagrammable from its
      // file tree, so only a genuine fetch failure should abort the run.
      if (
        !readmeResult.ok &&
        !(readmeResult.error instanceof MissingReadmeError)
      ) {
        archive?.stop();
        throw readmeResult.error;
      }
      return {
        ...metadata,
        fileTree: tree.fileTree,
        readme: readmeResult.ok ? readmeResult.value : "",
        pathTypes: tree.pathTypes,
        sourceBlobs: tree.sourceBlobs,
        treeTruncated: tree.treeTruncated,
        ...(tree.leftOut ? { leftOut: tree.leftOut } : {}),
        archive,
      };
    }
    // A word for a reason, as in repository-archive.ts.
    listing.abort("the archive was first");
  }
  const readmeSize = archived.readmeBlob?.size ?? 0;
  if (readmeSize > MAX_README_BYTES)
    throw new Error(REPOSITORY_TOO_LARGE_ERROR);
  // None in the archive: a link to one elsewhere, or none at all.
  const readme =
    archived.readme ??
    (await getReadme(username, repo, headers, signal).catch(
      (error: unknown) => {
        if (error instanceof MissingReadmeError) return "";
        throw error;
      },
    ));
  return {
    ...metadata,
    fileTree: archived.fileTree,
    readme,
    pathTypes: archived.pathTypes,
    sourceBlobs: archived.sourceBlobs,
    treeTruncated: false,
    ...(archived.leftOut ? { leftOut: archived.leftOut } : {}),
    archive,
  };
}

/**
 * Read with the server's own credentials, moving to another credential once
 * when GitHub says the one used is spent. A visitor's own token is never
 * swapped out: its limit is theirs.
 */
async function fetchGithubDataOnUnthrottledCredential(
  username: string,
  repo: string,
  githubPat: string | undefined,
  signal: AbortSignal | undefined,
  options: GithubReadOptions,
): Promise<GithubData> {
  try {
    return await fetchGithubData(username, repo, githubPat, signal, options);
  } catch (error) {
    if (
      githubPat?.trim() ||
      !(error instanceof GitHubRequestError) ||
      !error.rateLimited ||
      signal?.aborted ||
      !hasUnthrottledGitHubCredential()
    )
      throw error;
    console.info(
      JSON.stringify({ event: "generate.github.rate_limit_failover" }),
    );
    return fetchGithubData(username, repo, githubPat, signal, options);
  }
}

export async function getGithubData(
  username: string,
  repo: string,
  githubPat?: string,
  signal?: AbortSignal,
  options: GithubReadOptions = {},
): Promise<GithubData> {
  try {
    return await fetchGithubDataOnUnthrottledCredential(
      username,
      repo,
      githubPat,
      signal,
      options,
    );
  } catch (error) {
    if (
      !githubPat?.trim() ||
      !(error instanceof GitHubRequestError) ||
      ![401, 403, 404].includes(error.status) ||
      signal?.aborted
    )
      throw error;

    // An expired/restricted saved token must not block public repositories.
    // No caller token means fetchGithubData rejects private metadata BEFORE
    // reading contents, even if the server's installation could access it.
    try {
      const publicData = await fetchGithubData(
        username,
        repo,
        undefined,
        signal,
        options,
      );
      console.info(
        JSON.stringify({ event: "generate.github.public_fallback_succeeded" }),
      );
      return { ...publicData, usedPublicFallback: true };
    } catch {
      // Preserve the caller's actionable credential/access failure without
      // revealing whether the server can see a private repository.
      signal?.throwIfAborted();
      throw error;
    }
  }
}
