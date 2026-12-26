import type { GithubData } from "./github";
import { toTaggedMessage } from "./format";
import {
  digestReadme,
  isManifestPath,
  rankSourcePaths,
  readingRules,
} from "./repository-context";
import { readRepositoryFiles } from "./repository-files";
import { buildRepositoryMap, type RepositoryMap } from "./repository-map";
import { logLeftOut } from "./repository-shape";
import { excerptFiles } from "./source-context";
import {
  createReferenceResolver,
  readWorkspacePackages,
} from "./source-references";
import { namesOverLimit } from "./source-symbols";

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

const MAX_RANKED_BY_NAME = 200;
const MIN_EXCERPT_CHARACTERS = 900;
const README = /^readme(?:\.[a-z0-9]+)?$/i;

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
  const { texts, unavailableCount } = await readRepositoryFiles({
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
    resolve: createReferenceResolver(pathTypes, readWorkspacePackages(texts)),
    budget: rules.mapCharacters,
    isSmall: rules.isSmall,
  });
  logLeftOut(githubData.leftOut, namesOverLimit.get(map.links));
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
