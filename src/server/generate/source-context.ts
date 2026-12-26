import type { GithubData } from "./github";
import { MAX_SOURCE_FILES, readingRules } from "./repository-context";
import { condenseSource, excerptSource } from "./source-excerpt";
import { readSourceFiles } from "./source-read";

export interface SourceContext {
  text: string;
  /** Files excerpted for the model. */
  paths: string[];
}

const NO_SOURCE_FILES =
  "No source files could be read. Use documented relationships only.";
// Room for the lines around the excerpts.
const EXCERPT_MARKERS = 1_000;
const MAX_EXCERPT_CHARACTERS = 10_000;

/**
 * Code from each file, sharing `characters` fairly: every one is covered, not
 * just the first long one. What is left out is marked; its absence never
 * proves that something isn't there.
 */
export function excerptFiles(
  files: ReadonlyMap<string, string>,
  characters: number,
): string {
  const available = Array.from(files, ([path, text]) => ({
    path,
    text: condenseSource(text, path),
  }));
  const limits = available.map(() => 0);
  let remaining = characters;
  let pending = available.map((_, index) => index);
  while (pending.length && remaining > 0) {
    const share = Math.floor(remaining / pending.length);
    if (!share) break;
    const next: number[] = [];
    for (const index of pending) {
      const allocation = Math.min(
        share,
        Math.min(available[index]!.text.length, MAX_EXCERPT_CHARACTERS) -
          limits[index]!,
      );
      limits[index]! += allocation;
      remaining -= allocation;
      if (
        limits[index]! <
        Math.min(available[index]!.text.length, MAX_EXCERPT_CHARACTERS)
      )
        next.push(index);
    }
    pending = next;
  }
  return available
    .map((entry, index) => {
      const limit = limits[index]!;
      const truncated = entry.text.length > limit;
      const text = excerptSource(entry.text, limit);
      return `FILE ${entry.path}${truncated ? " (partial)" : ""}\n${text}`;
    })
    .join("\n");
}

/** The code the video writers read, and quote on screen. */
export async function fetchSourceContext(params: {
  username: string;
  repo: string;
  githubData: GithubData;
  selectedPaths: string[];
  githubPat?: string;
  signal?: AbortSignal;
  sourceCharacters: number;
}): Promise<SourceContext> {
  const { isSource } = readingRules(params.githubData.pathTypes);
  const paths = params.selectedPaths
    .filter(isSource)
    .slice(0, MAX_SOURCE_FILES);
  const texts = await readSourceFiles({
    ...params,
    paths,
    needed: new Set(paths),
  });
  const files = new Map(
    paths.flatMap((path) =>
      texts.has(path) ? [[path, texts.get(path)!] as const] : [],
    ),
  );
  if (!files.size) return { text: NO_SOURCE_FILES, paths: [] };
  return {
    text: excerptFiles(files, params.sourceCharacters - EXCERPT_MARKERS).slice(
      0,
      params.sourceCharacters,
    ),
    paths: [...files.keys()],
  };
}
