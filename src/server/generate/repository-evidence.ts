import type { GithubData } from "./github";
import { toTaggedMessage } from "./format";
import {
  digestReadme,
  isManifestPath,
  rankSourcePaths,
  readingRules,
} from "./repository-context";
import { buildRepositoryMap, type RepositoryMap } from "./repository-map";
import { excerptFiles } from "./source-context";
import { readNotebook } from "./source-excerpt";
import { readSourceFiles } from "./source-read";
import { createReferenceResolver } from "./source-references";

/**
 * The same text, holding on to nothing else. A name cut out of a file keeps
 * the whole file in memory (V8 makes it a view), and the links are kept for as
 * long as the model writes: with their names went every file of the repository.
 */
function detached(text: string): string {
  return Buffer.from(text).toString();
}

/** Everything a diagram is drawn from. */
export interface RepositoryEvidence {
  /** The message the model gets. */
  prompt: string;
  map: RepositoryMap;
  /** The files read, whole. */
  readPaths: string[];
  /** Files wanted but not read. */
  unavailableCount: number;
  /** Hardly any code: the model is told what else there is to draw. */
  isSmall: boolean;
}

// How long the archive may keep coming once GitHub has listed the tree. Reading
// files one by one instead takes longer than this.
const ARCHIVE_LIMIT_MS = 1_200;
// Read one by one when the archive did not bring them: the best by name, and
// the largest, since a name says nothing about most of those.
const NAMED_FILES = 16;
const LARGEST_FILES = 12;
const MAX_RANKED_BY_NAME = 200;
const MIN_EXCERPT_CHARACTERS = 900;
const README = /^readme(?:\.[a-z0-9]+)?$/i;

async function readFiles(params: {
  username: string;
  repo: string;
  githubData: GithubData;
  byName: readonly string[];
  isSource: (path: string) => boolean;
  githubPat?: string;
  signal?: AbortSignal;
}): Promise<{ texts: Map<string, string>; unavailableCount: number }> {
  const { githubData, isSource } = params;
  const { archive, sourceBlobs } = githubData;
  const texts = new Map<string, string>();
  let isWhole = false;
  if (archive) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    isWhole = await Promise.race([
      archive.done,
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), ARCHIVE_LIMIT_MS);
      }),
    ]);
    clearTimeout(timer);
    archive.stop();
    params.signal?.throwIfAborted();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (const [path, bytes] of archive.files) {
      // Never held twice, as bytes and as text: a run shares 128 MB.
      archive.files.delete(path);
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
  }
  if (isWhole) return { texts, unavailableCount: 0 };

  const largest = [...(sourceBlobs ?? [])]
    .filter(([path]) => isSource(path) && !isManifestPath(path))
    .sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1))
    .slice(0, LARGEST_FILES)
    .map(([path]) => path);
  const wanted = [
    ...new Set([...params.byName.slice(0, NAMED_FILES), ...largest]),
  ].filter((path) => !texts.has(path));
  const read = wanted.length
    ? await readSourceFiles({
        ...params,
        paths: wanted,
        needed: new Set(wanted.slice(0, 12)),
      })
    : new Map<string, string>();
  for (const [path, text] of read) texts.set(path, text);
  return { texts, unavailableCount: wanted.length - read.size };
}

export async function readRepositoryEvidence(params: {
  username: string;
  repo: string;
  githubData: GithubData;
  githubPat?: string;
  signal?: AbortSignal;
}): Promise<RepositoryEvidence> {
  const { githubData } = params;
  const { pathTypes, sourceBlobs } = githubData;
  const rules = readingRules(pathTypes);
  const byName = rankSourcePaths(githubData, MAX_RANKED_BY_NAME);
  const { texts, unavailableCount } = await readFiles({
    ...params,
    byName,
    isSource: rules.isSource,
  });
  const size = (path: string) =>
    sourceBlobs?.get(path)?.size ?? texts.get(path)?.length ?? 0;
  let sourcePaths = [...pathTypes]
    .filter(([path, type]) => type === "blob" && rules.isSource(path))
    .map(([path]) => path);
  // Nothing but a README: then that is what is drawn.
  if (!sourcePaths.length)
    sourcePaths = [...pathTypes.keys()].filter((path) => README.test(path));
  const map = buildRepositoryMap({
    texts,
    sourcePaths,
    pathTypes,
    size,
    nameRank: new Map(byName.map((path, index) => [path, index])),
    resolve: createReferenceResolver(pathTypes),
    budget: rules.mapCharacters,
  });
  for (const links of map.links.values())
    for (const link of links) if (link.name) link.name = detached(link.name);
  // The links say who uses whom. Only a small repository has room to show how.
  const room = rules.codeCharacters - map.text.length;
  const shown = [...map.ranked, ...byName.filter(isManifestPath)]
    .filter((path) => texts.has(path))
    .slice(0, Math.max(0, Math.floor(room / MIN_EXCERPT_CHARACTERS)));
  const code = shown.length
    ? excerptFiles(new Map(shown.map((path) => [path, texts.get(path)!])), room)
    : "";
  const about = [params.repo, githubData.description].filter(Boolean);
  return {
    prompt: toTaggedMessage({
      repository: about.join(": "),
      readme: digestReadme(githubData.readme, rules.readmeCharacters),
      map: map.text || "No source files could be read.",
      ...(code ? { code } : {}),
    }),
    map,
    readPaths: [...texts.keys()],
    unavailableCount,
    isSmall: rules.isSmall,
  };
}
