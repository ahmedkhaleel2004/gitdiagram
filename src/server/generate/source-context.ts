import { condenseSource, excerptSource, readNotebook } from "./source-excerpt";
import { getGitHubApiHeaders } from "../github-auth";
import { matchesGitBlob, type GithubData, type SourceBlob } from "./github";
import {
  MAX_REFERENCE_FILES,
  MAX_SOURCE_FILES,
  isManifestPath,
  maxSourceBytes,
  readingRules,
} from "./repository-context";
import { createReferenceResolver } from "./source-references";
import { findUsedNames } from "./source-symbols";

interface SourceExcerpt {
  path: string;
  text: string;
  truncated: boolean;
}
export interface SourceContext {
  text: string;
  /** Files excerpted for the model. */
  paths: string[];
  /** Every file read in full: the excerpted ones and the reference-only ones. */
  readPaths?: string[];
  /** For each file read, the repository files it imports or names. */
  references?: Record<string, string[]>;
  unavailableCount: number;
}

const NO_SOURCE_FILES =
  "No source files could be read. Use documented relationships only.";
// Parallel reads; the CDN serves public files without spending API quota.
const READ_CONCURRENCY = 6;
// Ranked files read beside the excerpt picks. Reading what those import in a
// second round took as long again and named fewer core modules.
const RANKED_REFERENCE_FILES = 16;
// A file takes about 0.2 s, and one request in a thousand is never answered:
// 4 in 100 diagrams waited out a 12 s limit for it. The index is about as good
// without the last quarter of the files, so once there are enough no more are
// started, and those on their way get a moment.
const READ_LIMIT_MS = 3_000;
const FILE_LIMIT_MS = 1_200;
const ENOUGH_FILES = 12;
const ENOUGH_MS = 1_200;
const STRAGGLER_MS = 300;
// The largest files of the repository, read whatever they are called: a name
// says nothing about most of them, and the main module is rarely a small one.
const LARGEST_FILES = 12;
const MAX_LISTED_LARGEST_FILES = 60;
const MAX_REFERENCES_SHOWN = 6;
// Of the index, what may go to connections before every file has its name.
const MAX_CONNECTION_SHARE = 0.6;
const MAX_CORE_MODULES = 20;
const MIN_EXCERPT_CHARACTERS = 900;
// Room for the lines around the excerpts.
const EXCERPT_MARKERS = 1_000;
// Widely imported for their declarations, not their behavior.
const SUPPORTING_FILE =
  /(?:^|\/)(?:types?|constants?|utils?|helpers?|errors?|[^/]*Error)\.[^/]+$|\.d\.ts$/i;
// A module file names its siblings, unless it is large enough to be the module.
const MODULE_FILE = /(?:^|\/)(?:index|mod|__init__)\.(?!html?$)[^/]+$/i;
const MIN_MODULE_BYTES = 6_000;

/** A file that mostly re-exports or declares other modules. */
function isReexportBarrel(text: string): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^(?:\/\/|#|\*|\/\*)/.test(line));
  if (!lines.length) return true;
  const declarations = lines.filter((line) =>
    /^(?:export\s+(?:\*|\{[^}]*\}|type\s+\{[^}]*\})\s+from\s|export\s+\*\s+as\s|(?:pub(?:\([^)]*\))?\s+)?(?:mod|use)\s|from\s+\.\S*\s+import\s)/.test(
      line,
    ),
  ).length;
  return declarations / lines.length >= 0.6;
}

type IndexEntry = {
  path: string;
  status: "read" | "not read";
  references?: string[];
  /** The most telling name it uses from each of them. */
  names?: ReadonlyMap<string, string>;
};

/** The end of a path that no other of these paths shares: "views/index.ts". */
function shortNames(paths: readonly string[]): Map<string, string> {
  const uses = new Map<string, number>();
  const endings = (path: string) => {
    const parts = path.split("/");
    return parts.map((_, index) => parts.slice(-index - 1).join("/"));
  };
  for (const path of paths)
    for (const ending of endings(path))
      uses.set(ending, (uses.get(ending) ?? 0) + 1);
  return new Map(
    paths.map((path) => [
      path,
      endings(path).find((ending) => uses.get(ending) === 1) ?? path,
    ]),
  );
}

/**
 * A compact map of the files that matter most: which were read, and which
 * exist but were not. It tells the model which core modules exist (so they
 * are not dropped) and which connections GitDiagram actually saw in the code
 * (so arrows can be trusted). Files are listed under their folder and named by
 * the shortest ending that is theirs alone. The system prompt explains the
 * notation, where it costs almost nothing per diagram.
 */
export function formatSourceIndex(
  entries: IndexEntry[],
  budget: number,
  core: readonly string[] = [],
): string {
  if (!entries.length) return "";
  const isCore = new Set(core);
  const names = shortNames(entries.map((entry) => entry.path));
  const folders = new Map<string, string[]>();
  const unread = new Map<string, string[]>();
  const header = "SOURCE INDEX";
  const footer = "END SOURCE INDEX";
  let characters = header.length + footer.length + 14;
  for (const entry of entries) {
    const cut = entry.path.lastIndexOf("/") + 1;
    const folder = entry.path.slice(0, cut);
    const mark = isCore.has(entry.path) ? "*" : "";
    const name = `${mark}${entry.path.slice(cut)}`;
    const unreadFiles = unread.get(folder);
    if (entry.status === "not read") {
      const cost = name.length + 1 + (unreadFiles ? 0 : folder.length + 8);
      if (characters + cost > budget) continue;
      if (unreadFiles) unreadFiles.push(name);
      else unread.set(folder, [name]);
      characters += cost;
      continue;
    }
    const lines = folders.get(folder);
    const place = lines ? 0 : (folder || "root").length + 3;
    // The ones it uses by name first, then the core modules.
    const weight = (path: string) =>
      (entry.names?.has(path) ? 2 : 0) + (isCore.has(path) ? 1 : 0);
    const references = [...(entry.references ?? [])].sort(
      (a, b) => weight(b) - weight(a),
    );
    const shown = references.slice(0, MAX_REFERENCES_SHOWN).map((path) => {
      const used = entry.names?.get(path);
      return `${names.get(path) ?? path}${used ? `(${used})` : ""}`;
    });
    const more = references.length - shown.length;
    const line = [
      `${name}${shown.length ? ` -> ${shown.join(" ")}${more > 0 ? ` +${more}` : ""}` : ""}`,
      name,
    ].find(
      (text) =>
        characters + place + text.length + 1 <=
        budget * (text === name ? 1 : MAX_CONNECTION_SHARE),
    );
    if (!line) continue;
    if (lines) lines.push(line);
    else folders.set(folder, [line]);
    characters += place + line.length + 1;
  }
  return [
    header,
    ...[...folders]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .flatMap(([folder, lines]) => [`[${folder || "root"}]`, ...lines.sort()]),
    ...(unread.size
      ? [
          "NOT READ",
          ...[...unread]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(
              ([folder, files]) => `${folder || "(root)"}: ${files.join(" ")}`,
            ),
        ]
      : []),
    footer,
  ].join("\n");
}

// Source reads never follow a redirect: `redirect: "manual"` hands a 3xx back
// as a response that is not `ok`, which every read treats as "no file".
// (`redirect: "error"` meant the same on Node, but Cloudflare Workers rejects
// that option with a TypeError: every diagram made there read no source files
// at all until this was changed.)
async function readBoundedBytes(
  response: Response,
  limit: number,
): Promise<Buffer | null> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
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
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

async function readBlob(params: {
  username: string;
  repo: string;
  path: string;
  blob: SourceBlob;
  headers: HeadersInit;
  signal: AbortSignal;
}): Promise<SourceExcerpt | null> {
  const response = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(params.username)}/${encodeURIComponent(params.repo)}/git/blobs/${params.blob.sha}`,
    {
      headers: params.headers,
      signal: params.signal,
      cache: "no-store",
      redirect: "manual",
    },
  );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const bytes = await readBoundedBytes(
    response,
    maxSourceBytes(params.path) * 2,
  );
  if (!bytes) return null;
  const data = JSON.parse(bytes.toString("utf8")) as {
    encoding?: string;
    content?: string;
    size?: number;
  };
  if (
    data.encoding !== "base64" ||
    typeof data.content !== "string" ||
    (data.size ?? 0) > maxSourceBytes(params.path)
  )
    return null;
  const sourceBytes = Buffer.from(data.content, "base64");
  if (
    sourceBytes.length > maxSourceBytes(params.path) ||
    sourceBytes.includes(0)
  )
    return null;
  if (!matchesGitBlob(sourceBytes, params.blob.sha)) return null;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  return { path: params.path, text, truncated: false };
}

// Public content delivery avoids spending REST quota on each source file.
// Verify the Git blob hash so a branch move cannot mix tree and file versions.
// No credentials are sent to this host; private repositories stay on the API.
async function readPublicSource(params: {
  username: string;
  repo: string;
  branch: string;
  path: string;
  blob: SourceBlob;
  signal: AbortSignal;
}): Promise<SourceExcerpt | "changed" | null> {
  const url = `https://raw.githubusercontent.com/${encodeURIComponent(params.username)}/${encodeURIComponent(params.repo)}/${encodeURIComponent(params.branch)}/${params.path.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, {
    signal: params.signal,
    cache: "no-store",
    redirect: "manual",
  });
  const bytes = await readBoundedBytes(response, maxSourceBytes(params.path));
  if (!bytes || bytes.includes(0)) return null;
  if (!matchesGitBlob(bytes, params.blob.sha)) return "changed";
  return {
    path: params.path,
    text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    truncated: false,
  };
}

export async function fetchSourceContext(params: {
  username: string;
  repo: string;
  githubData: GithubData;
  selectedPaths: string[];
  /** Read in full only for the source index's reference lists. */
  referencePaths?: string[];
  /** Listed in the source index by name and size, never read. */
  listedPaths?: string[];
  githubPat?: string;
  signal?: AbortSignal;
  /** More than a diagram needs, for the video writers. */
  sourceCharacters?: number;
}): Promise<SourceContext> {
  params.signal?.throwIfAborted();
  if (params.githubData.isPrivate && !params.githubPat?.trim())
    throw new Error(
      "A GitHub token is required to analyze a private repository.",
    );
  const rules = readingRules(params.githubData.pathTypes);
  const { isSource } = rules;
  const sourceCharacters = params.sourceCharacters ?? rules.sourceCharacters;
  const excerptTarget = params.selectedPaths
    .filter(isSource)
    .slice(0, MAX_SOURCE_FILES);
  const excerptCandidates = new Set(excerptTarget);
  // The ranked reading list: the files picked for excerpts, then the next
  // ranked ones. Callers that pass no reference paths read only their picks.
  const ranked = [...excerptTarget];
  const rankedSet = new Set(ranked);
  for (const path of params.referencePaths ?? []) {
    if (ranked.length >= MAX_SOURCE_FILES + MAX_REFERENCE_FILES) break;
    if (!isSource(path) || rankedSet.has(path)) continue;
    ranked.push(path);
    rankedSet.add(path);
  }
  // Best-effort enrichment gets its own short budget, but caller cancellation
  // always propagates. Never cache source bodies or follow repository URLs.
  const deadline = AbortSignal.timeout(READ_LIMIT_MS);
  const signal = params.signal
    ? AbortSignal.any([params.signal, deadline])
    : deadline;
  if (!params.githubData.sourceBlobs?.size)
    return {
      text: NO_SOURCE_FILES,
      paths: [],
      readPaths: [],
      references: {},
      unavailableCount: excerptTarget.length,
    };
  const headers = params.githubData.isPrivate
    ? await getGitHubApiHeaders({ githubPat: params.githubPat })
    : {};
  const texts = new Map<string, string>();
  let changedSourceRecoveries = 0;
  const stragglers = new AbortController();
  let stragglerTimer: ReturnType<typeof setTimeout> | undefined;
  const read = async (path: string, blob: SourceBlob) => {
    const request = {
      ...params,
      path,
      blob,
      signal: AbortSignal.any([
        signal,
        stragglers.signal,
        AbortSignal.timeout(FILE_LIMIT_MS),
      ]),
    };
    if (params.githubData.isPrivate) return readBlob({ ...request, headers });
    const source = await readPublicSource({
      ...request,
      branch: params.githubData.defaultBranch,
    });
    if (source !== "changed") return source;
    // A fresh commit or stale CDN entry can hide the most important file.
    // Recover its immutable blob with at most two REST reads, inside the same
    // ingestion deadline. Ordinary CDN failures do not fan out into a dozen
    // quota-consuming API requests, and reference-only files are never worth a
    // recovery.
    if (!excerptCandidates.has(path) || changedSourceRecoveries++ >= 2)
      return null;
    return readBlob({
      ...request,
      headers: await getGitHubApiHeaders({
        githubPat: params.githubData.usedPublicFallback
          ? undefined
          : params.githubPat,
      }),
    });
  };
  const readAll = async (paths: string[]) => {
    let next = 0;
    const started = performance.now();
    const isEnough = () =>
      texts.size >= ENOUGH_FILES && performance.now() - started > ENOUGH_MS;
    await Promise.all(
      Array.from({ length: READ_CONCURRENCY }, async () => {
        while (next < paths.length && !signal.aborted && !isEnough()) {
          const path = paths[next++]!;
          const blob = params.githubData.sourceBlobs?.get(path);
          if (
            !blob ||
            blob.size > maxSourceBytes(path) ||
            !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(blob.sha)
          )
            continue;
          // One that never answered is asked again, if it is worth an excerpt.
          for (let tries = excerptCandidates.has(path) ? 2 : 1; tries; tries--)
            try {
              const source = await read(path, blob);
              if (source)
                texts.set(
                  path,
                  /\.ipynb$/i.test(path)
                    ? readNotebook(source.text)
                    : source.text,
                );
              break;
            } catch (error) {
              params.signal?.throwIfAborted();
              if ((error as Error).name !== "TimeoutError") break;
              if (signal.aborted || stragglers.signal.aborted) break;
            }
        }
        if (texts.size >= ENOUGH_FILES)
          stragglerTimer ??= setTimeout(() => stragglers.abort(), STRAGGLER_MS);
      }),
    ).finally(() => clearTimeout(stragglerTimer));
  };
  const resolveReferences = createReferenceResolver(
    params.githubData.pathTypes,
  );
  const references: Record<string, string[]> = {};
  const size = (path: string) => params.githubData.sourceBlobs?.get(path)?.size;
  const isSupporting = (path: string) =>
    SUPPORTING_FILE.test(path) ||
    (MODULE_FILE.test(path) && (size(path) ?? 0) < MIN_MODULE_BYTES);
  const bySize = params.referencePaths
    ? [...params.githubData.sourceBlobs]
        .filter(
          ([path, blob]) =>
            blob.size <= maxSourceBytes(path) &&
            !isManifestPath(path) &&
            !isSupporting(path) &&
            isSource(path),
        )
        .sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1))
        .slice(0, MAX_LISTED_LARGEST_FILES)
        .map(([path]) => path)
    : [];
  // The excerpt picks, the largest files, which name-based ranking cannot know
  // about, and last the ones that can be missed: the next-ranked.
  const toRead = [
    ...new Set([
      ...ranked.slice(0, MAX_SOURCE_FILES),
      ...bySize.slice(0, LARGEST_FILES),
      ...ranked.slice(0, MAX_SOURCE_FILES + RANKED_REFERENCE_FILES),
    ]),
  ];
  await readAll(toRead);
  params.signal?.throwIfAborted();
  const readOrder = toRead.filter((path) => texts.has(path));
  for (const path of readOrder)
    references[path] = resolveReferences(path, texts.get(path)!);
  const position = new Map(ranked.map((path, index) => [path, index]));
  const dependedOn = new Map<string, number>();
  for (const list of Object.values(references))
    for (const path of list)
      if (
        !texts.has(path) &&
        params.githubData.pathTypes.get(path) === "blob" &&
        isSource(path)
      )
        dependedOn.set(path, (dependedOn.get(path) ?? 0) + 1);
  // Never read, but what was read depends on them.
  const followed = [...dependedOn]
    .sort(
      ([a, aCount], [b, bCount]) =>
        bCount - aCount ||
        (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity) ||
        (a < b ? -1 : a > b ? 1 : 0),
    )
    .map(([path]) => path);
  const usedNames = findUsedNames(texts, references);
  const readSet = new Set(readOrder);
  // Excerpt the files the others connect through. A file that neither uses
  // nor is used by anything read (a stray script) gives up its excerpt,
  // unless nothing read is connected at all (a language without resolvable
  // references) or it is the manifest.
  const usedBy = new Map<string, number>();
  for (const path of readOrder)
    for (const target of references[path] ?? [])
      if (readSet.has(target) && target !== path)
        usedBy.set(target, (usedBy.get(target) ?? 0) + 1);
  const degree = (path: string) =>
    Math.min(8, usedBy.get(path) ?? 0) * 4 +
    Math.min(8, references[path]?.length ?? 0);
  const connected = readOrder.some((path) => degree(path) > 0);
  // Name-based rank still matters, but a file many others use outranks one
  // picked for its name (a crawled file ranks last by name).
  const priority = (path: string) =>
    -0.4 * (position.get(path) ?? ranked.length) +
    degree(path) -
    (connected && !degree(path) && !isManifestPath(path) ? 15 : 0);
  const excerptSet = new Set(
    [...readOrder]
      .sort((a, b) => priority(b) - priority(a))
      .slice(0, excerptTarget.length),
  );
  const available: SourceExcerpt[] = readOrder
    .filter((path) => excerptSet.has(path))
    .map((path) => ({
      path,
      text: condenseSource(texts.get(path)!, path),
      truncated: false,
    }));
  // A short checklist of core modules: files others use, or large ones,
  // excluding strays and the manifest. A model given only "cover the main
  // modules" drops small but real ones (a proxy's URL canonicalizer).
  const usedUnread = new Map<string, number>();
  for (const path of readOrder)
    for (const target of references[path] ?? [])
      if (
        !readSet.has(target) &&
        params.githubData.pathTypes.get(target) === "blob" &&
        isSource(target)
      )
        usedUnread.set(target, (usedUnread.get(target) ?? 0) + 1);
  const coreScore = (path: string) =>
    3 *
      Math.min(
        4,
        (readSet.has(path) ? usedBy.get(path) : usedUnread.get(path)) ?? 0,
      ) +
    Math.min(6, Math.log2(1 + (size(path) ?? 0) / 1000));
  const core = [...readOrder, ...usedUnread.keys()]
    .filter(
      (path) =>
        !isManifestPath(path) &&
        !isSupporting(path) &&
        !(texts.has(path) && isReexportBarrel(texts.get(path)!)) &&
        !(connected && readSet.has(path) && !degree(path)),
    )
    .map((path) => ({ path, score: coreScore(path) }))
    .filter((entry) => entry.score >= 3)
    .sort(
      (a, b) =>
        b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    )
    .slice(0, MAX_CORE_MODULES)
    .map((entry) => entry.path);
  // A file that only re-exports its siblings adds a long line and no fact.
  const inIndex = readOrder.filter(
    (path) =>
      isManifestPath(path) ||
      !isSupporting(path) ||
      !isReexportBarrel(texts.get(path)!),
  );
  const unread = [
    ...new Set([
      ...core,
      ...followed,
      ...ranked,
      ...readOrder.flatMap((path) => references[path] ?? []),
      ...bySize,
      ...(params.listedPaths ?? []),
    ]),
  ].filter(
    (path) =>
      !readSet.has(path) &&
      params.githubData.pathTypes.get(path) === "blob" &&
      isSource(path),
  );
  const rank = new Map(core.map((path, index) => [path, index]));
  const importance = (path: string) => rank.get(path) ?? core.length;
  const index = formatSourceIndex(
    [
      ...inIndex.map((path) => ({
        path,
        status: "read" as const,
        // A picture is no part of an architecture, a page's stylesheet is.
        references: references[path]!.filter(
          (target) =>
            params.githubData.pathTypes.get(target) === "tree" ||
            (isSource(target) && !isSupporting(target)) ||
            (/\.html?$/i.test(path) && /\.css$/i.test(target)),
        ),
        names: usedNames.get(path),
      })),
      ...unread.map((path) => ({ path, status: "not read" as const })),
    ].sort(
      (a, b) =>
        importance(a.path) - importance(b.path) ||
        coreScore(b.path) - coreScore(a.path),
    ),
    sourceCharacters,
    core,
  );
  // Fair excerpts preserve coverage of every selected subsystem, not just the
  // first long file. Clearly mark omitted bodies; absence never proves no edge.
  const unavailableCount = excerptTarget.length - available.length;
  // A few lines of a dozen files say less than a page of the first ones.
  available.splice(
    Math.max(
      0,
      Math.floor(
        (sourceCharacters - EXCERPT_MARKERS - index.length) /
          MIN_EXCERPT_CHARACTERS,
      ),
    ),
  );
  const limits = available.map(() => 0);
  let remaining = sourceCharacters - EXCERPT_MARKERS - index.length;
  let pending = available.map((_, index) => index);
  while (pending.length && remaining > 0) {
    const share = Math.floor(remaining / pending.length);
    if (!share) break;
    const next: number[] = [];
    for (const index of pending) {
      const allocation = Math.min(
        share,
        Math.min(available[index]!.text.length, 10_000) - limits[index]!,
      );
      limits[index]! += allocation;
      remaining -= allocation;
      if (limits[index]! < Math.min(available[index]!.text.length, 10_000))
        next.push(index);
    }
    pending = next;
  }
  const excerpts = available.map((entry, index) => {
    const limit = limits[index]!;
    const truncated = entry.text.length > limit;
    const text = excerptSource(entry.text, limit);
    return `FILE ${entry.path}${truncated ? " (partial)" : ""}\n${text}`;
  });
  // With no room for excerpts the index is the evidence, and needs no apology.
  const text = [index, ...excerpts, readOrder.length ? "" : NO_SOURCE_FILES]
    .filter(Boolean)
    .join("\n");
  return {
    text: text.slice(0, sourceCharacters),
    paths: available.map((entry) => entry.path),
    readPaths: readOrder,
    references: Object.fromEntries(
      readOrder.map((path) => [path, references[path] ?? []]),
    ),
    unavailableCount,
  };
}
