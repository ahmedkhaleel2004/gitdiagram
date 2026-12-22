import { getGitHubApiHeaders } from "../github-auth";
import { matchesGitBlob, type GithubData, type SourceBlob } from "./github";
import { maxSourceBytes } from "./repository-context";
import { readNotebook } from "./source-excerpt";

// Reads chosen files one by one: for the video writers, and for a diagram when
// the archive (repository-archive.ts) did not bring them.

interface SourceFile {
  path: string;
  text: string;
}

// Parallel reads; the CDN serves public files without spending API quota.
const READ_CONCURRENCY = 6;
// A file takes about 0.2 s, and one request in a thousand is never answered:
// 4 in 100 diagrams waited out a 12 s limit for it. So once there are enough no
// more are started, and those on their way get a moment.
const READ_LIMIT_MS = 3_000;
const FILE_LIMIT_MS = 1_200;
const ENOUGH_FILES = 12;
const ENOUGH_MS = 1_200;
const STRAGGLER_MS = 300;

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
}): Promise<SourceFile | null> {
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
  return { path: params.path, text };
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
}): Promise<SourceFile | "changed" | null> {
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
  };
}

/**
 * The text of each path that could be read. `needed` ones are asked for again
 * when GitHub does not answer. Best effort with its own short budget, but the
 * caller's cancellation always propagates. Never cached.
 */
export async function readSourceFiles(params: {
  username: string;
  repo: string;
  githubData: GithubData;
  paths: readonly string[];
  needed: ReadonlySet<string>;
  githubPat?: string;
  signal?: AbortSignal;
}): Promise<Map<string, string>> {
  params.signal?.throwIfAborted();
  if (params.githubData.isPrivate && !params.githubPat?.trim())
    throw new Error(
      "A GitHub token is required to analyze a private repository.",
    );
  const { paths, needed } = params;
  const deadline = AbortSignal.timeout(READ_LIMIT_MS);
  const signal = params.signal
    ? AbortSignal.any([params.signal, deadline])
    : deadline;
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
    if (!needed.has(path) || changedSourceRecoveries++ >= 2) return null;
    return readBlob({
      ...request,
      headers: await getGitHubApiHeaders({
        githubPat: params.githubData.usedPublicFallback
          ? undefined
          : params.githubPat,
      }),
    });
  };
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
        for (let tries = needed.has(path) ? 2 : 1; tries; tries--)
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
  params.signal?.throwIfAborted();
  return texts;
}
