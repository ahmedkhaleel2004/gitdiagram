import "server-only";

import { getGithubData } from "~/server/generate/github";
import {
  digestReadme,
  MAX_SOURCE_FILE_BYTES,
  isManifestPath,
  rankSourcePaths,
  readingRules,
  readingWorth,
} from "~/server/generate/repository-context";
import { readRepositoryFiles } from "~/server/generate/repository-files";
import {
  buildRepositoryMap,
  type RepositoryMap,
} from "~/server/generate/repository-map";
import {
  createReferenceResolver,
  readWorkspacePackages,
} from "~/server/generate/source-references";

// What a walkthrough is written from: the same reading of the repository a
// diagram gets, and then the whole text of the files that matter.

const MAP_CHARACTERS = 5_000;
const README_CHARACTERS = 5_000;
const RANKED_BY_NAME = 200;
const MOST_FOLDERS = 150;
const MOST_READ_LATER = 16;
// A huge repository's files take longer than a visitor would wait.
const PATIENCE_MS = 60_000;

export interface WalkthroughSource {
  commit: string;
  description: string;
  readme: string;
  map: string;
  /** Source files that were read, most important first. */
  ranked: string[];
  /** The outer folders with source in them: a large repository is not read whole. */
  folders: string[];
  texts: ReadonlyMap<string, string>;
  /** Reads more of its source files into `texts`, where they exist. */
  readMore: (paths: readonly string[]) => Promise<void>;
}

/** Why a repository gets no walkthrough. Not a failure. */
export class NoWalkthrough extends Error {
  name = "NoWalkthrough";
}

/** One file at a commit, without credentials: only a public one answers. */
async function readPublicFile(
  slug: string,
  commit: string,
  path: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(
    `https://raw.githubusercontent.com/${slug}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`,
    { signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
  );
  if (!response.ok) return null;
  const text = await response.text();
  return text.includes("\0") ? null : text;
}

async function headCommit(slug: string): Promise<string> {
  const token = process.env.GITHUB_PAT?.trim();
  const response = await fetch(
    `https://api.github.com/repos/${slug}/commits/HEAD`,
    {
      headers: {
        Accept: "application/vnd.github.sha",
        "User-Agent": "gitdiagram",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    },
  );
  const text = (await response.text()).trim();
  if (!response.ok || !/^[0-9a-f]{40}$/.test(text))
    throw new Error(`GitHub gave no commit for ${slug}: ${response.status}.`);
  return text;
}

/** The folders two levels deep that hold the most source files, by name. */
function outerFolders(paths: readonly string[]): string[] {
  const files = new Map<string, number>();
  for (const path of paths) {
    const folder = path.split("/").slice(0, -1).slice(0, 2).join("/");
    if (folder) files.set(folder, (files.get(folder) ?? 0) + 1);
  }
  return [...files]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .slice(0, MOST_FOLDERS)
    .map(([folder, count]) => `${folder}/ (${count})`)
    .sort();
}

/**
 * The files that were read, most important first: those the map gives a line
 * of their own, those that lead its folders (on the map of a large repository
 * nearly everything is a folder), then the rest by size and by how many use
 * them, before the ones only their name speaks for.
 */
function rankRead(
  map: RepositoryMap,
  texts: ReadonlyMap<string, string>,
  byName: readonly string[],
): string[] {
  const users = new Map<string, number>();
  for (const links of map.links.values())
    for (const { target } of links)
      users.set(target, (users.get(target) ?? 0) + 1);
  const weight = (path: string) =>
    (1 + texts.get(path)!.length / 1_000) ** 0.8 *
    (1 + (users.get(path) ?? 0)) ** 0.5;
  const leads = [...map.leads.values()].flatMap((list) =>
    list.slice(0, 2).map(({ path }) => path),
  );
  const rest = [...texts.keys()]
    .filter((path) => !isManifestPath(path))
    .sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
  return [
    ...new Set([...map.ranked, ...leads, ...rest.slice(0, 150), ...byName]),
  ].filter((path) => texts.has(path) && !isManifestPath(path));
}

/**
 * Reads a public repository. No visitor's token ever comes here, and one that
 * GitHub calls private is refused even when the server itself could read it.
 */
export async function readWalkthroughSource(
  username: string,
  repo: string,
  signal?: AbortSignal,
): Promise<WalkthroughSource> {
  const slug = `${username}/${repo}`;
  const commit = await headCommit(slug);
  const githubData = await getGithubData(username, repo, undefined, signal, {
    keepFromArchive: readingWorth,
  });
  if (githubData.isPrivate) throw new NoWalkthrough("private");
  const rules = readingRules(githubData.pathTypes);
  if (rules.isSmall) {
    githubData.archive?.stop();
    throw new NoWalkthrough("hardly any code");
  }
  const byName = rankSourcePaths(githubData, RANKED_BY_NAME);
  const { texts } = await readRepositoryFiles({
    username,
    repo,
    githubData,
    byName,
    isSource: rules.isSource,
    signal,
    patienceMs: PATIENCE_MS,
  });
  const sourcePaths = [...githubData.pathTypes]
    .filter(([path, type]) => type === "blob" && rules.isSource(path))
    .map(([path]) => path);
  const map = buildRepositoryMap({
    texts,
    sourcePaths,
    pathTypes: githubData.pathTypes,
    size: (path) =>
      githubData.sourceBlobs?.get(path)?.size ?? texts.get(path)?.length ?? 0,
    nameRank: new Map(byName.map((path, index) => [path, index])),
    resolve: createReferenceResolver(
      githubData.pathTypes,
      readWorkspacePackages(texts),
    ),
    budget: MAP_CHARACTERS,
  });
  const ranked = rankRead(map, texts, byName);
  if (ranked.length < 4) throw new NoWalkthrough("too few files were read");
  // The links name lines of one commit, so it must be the one that was read.
  if ((await headCommit(slug)) !== commit)
    throw new Error(`${slug} changed while it was read.`);
  return {
    commit,
    description: githubData.description ?? "",
    readme: digestReadme(githubData.readme, README_CHARACTERS),
    map: map.text,
    ranked,
    folders: outerFolders(sourcePaths),
    texts,
    async readMore(paths) {
      const missing = paths.filter(
        (path) =>
          !texts.has(path) &&
          githubData.pathTypes.get(path) === "blob" &&
          rules.isSource(path) &&
          (githubData.sourceBlobs?.get(path)?.size ?? 0) <=
            MAX_SOURCE_FILE_BYTES,
      );
      await Promise.all(
        missing.slice(0, MOST_READ_LATER).map(async (path) => {
          const text = await readPublicFile(slug, commit, path, signal);
          if (text) texts.set(path, text);
        }),
      );
    },
  };
}
