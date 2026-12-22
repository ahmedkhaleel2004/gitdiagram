import type { RepositoryPathType } from "./github";
import { isManifestPath } from "./repository-context";
import type { ReferenceResolver } from "./source-references";
import { linkFiles, type FileLink } from "./source-symbols";

// The map of a repository the model draws from: its most important files and
// folders, numbered, each with what it uses and by what name. Everything on it
// is computed from the code. The model answers with the numbers, so a node
// cannot name a wrong or a missing file.

const MAX_FILES = 44;
const MAX_CORE_FILES = 20;
const MAX_FOLDERS = 14;
const MAX_LINKS_SHOWN = 6;
// Finding the links of a huge repository is work: its largest files do.
const MAX_LINKED_FILES = 800;
const MAX_LINKED_CHARACTERS = 6_000_000;

// Widely used for their declarations, not their behavior.
const SUPPORTING_FILE =
  /(?:^|\/)(?:types?|constants?|utils?|helpers?|errors?|[^/]*Error)\.[^/]+$|\.d\.ts$/i;
// A module file names its siblings, unless it is large enough to be the module.
const MODULE_FILE = /(?:^|\/)(?:index|mod|__init__)\.(?!html?$)[^/]+$/i;
const MIN_MODULE_BYTES = 6_000;
const TOOLING =
  /(?:^|\/)(?:scripts?|tools?|ci|build|build-logic)\/|\.config\.[^/]+$|(?:^|\/)schema\.rb$/i;

export interface RepositoryMap {
  text: string;
  /** What each number stands for: entries[0] is number 1. */
  entries: string[];
  links: ReadonlyMap<string, readonly FileLink[]>;
  /** The files, most important first. */
  ranked: string[];
}

function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/**
 * The files to show, most important first. Measured on 46 repositories whose
 * core modules were listed by hand: this finds two thirds of them in its first
 * 20, ranking by name alone half (experiments/diagram-map/ranking.py).
 */
function rankFiles(params: {
  paths: readonly string[];
  size: (path: string) => number;
  links: ReadonlyMap<string, readonly FileLink[]>;
  /** Position in the ranking by name (rankSourcePaths). */
  nameRank: ReadonlyMap<string, number>;
}): string[] {
  const { links, nameRank } = params;
  const usedBy = new Map<string, number>();
  for (const list of links.values())
    for (const { target } of list)
      usedBy.set(target, (usedBy.get(target) ?? 0) + 1);
  const pool = params.paths
    .map((path) => {
      const size = params.size(path);
      return {
        path,
        folder: folderOf(path),
        score:
          Math.log(1 + size / 1000) +
          0.5 * Math.log(1 + (usedBy.get(path) ?? 0)) +
          0.4 * Math.log(1 + (links.get(path)?.length ?? 0)) -
          0.4 * path.split("/").length -
          1.5 * (Math.min(200, nameRank.get(path) ?? 200) / 200) -
          (MODULE_FILE.test(path) && size < MIN_MODULE_BYTES ? 3 : 0) -
          (SUPPORTING_FILE.test(path) ? 0.5 : 0) -
          (TOOLING.test(path) ? 3 : 0),
      };
    })
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
    .slice(0, MAX_FILES * 6);
  // Of a folder that already has files on the map, the next is worth less.
  const taken = new Map<string, number>();
  const picked: string[] = [];
  while (pool.length && picked.length < MAX_FILES) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach(({ score, folder }, index) => {
      const worth = score - 0.3 * Math.log(1 + (taken.get(folder) ?? 0));
      if (worth > bestScore) [best, bestScore] = [index, worth];
    });
    const [next] = pool.splice(best, 1);
    picked.push(next!.path);
    taken.set(next!.folder, (taken.get(next!.folder) ?? 0) + 1);
  }
  return picked;
}

/**
 * The parts a large repository is made of: starting from its root, the largest
 * folder is opened again and again, until there are enough. One whose files
 * are mostly on the map already is left out.
 */
function pickFolders(params: {
  paths: readonly string[];
  size: (path: string) => number;
  shown: ReadonlySet<string>;
}): Array<{ path: string; files: string[] }> {
  type Folder = { path: string; files: string[]; weight: number };
  const weigh = (files: string[]) =>
    files.reduce((sum, path) => sum + 500 + params.size(path), 0);
  const open = (folder: Folder): Folder[] => {
    const inside = new Map<string, string[]>();
    for (const path of folder.files) {
      const cut = path.indexOf("/", folder.path.length);
      const child = cut < 0 ? "" : path.slice(0, cut + 1);
      const files = inside.get(child);
      if (files) files.push(path);
      else inside.set(child, [path]);
    }
    return Array.from(inside, ([path, files]) => ({
      path,
      files,
      weight: weigh(files),
    })).filter((child) => child.path);
  };
  const parts: Folder[] = [{ path: "", files: [...params.paths], weight: 0 }];
  const isShown = ({ files }: Folder) =>
    weigh(files.filter((path) => params.shown.has(path))) > 0.6 * weigh(files);
  const useful = () =>
    parts.filter(
      (part) => part.path && part.files.length > 2 && !isShown(part),
    );
  while (useful().length < MAX_FOLDERS) {
    const next = parts
      .map((part) => ({ part, children: open(part) }))
      .filter(({ children }) => children.length)
      .sort(
        (a, b) =>
          Number(!b.part.path) - Number(!a.part.path) ||
          b.part.weight - a.part.weight,
      )[0];
    if (!next) break;
    const { part, children } = next;
    parts.splice(parts.indexOf(part), 1, ...children);
    // Files of its own keep an opened folder on the list.
    const own = part.files.filter((path) => folderOf(path) === part.path);
    if (part.path && own.length > 2)
      parts.push({ path: part.path, files: own, weight: weigh(own) / 4 });
    if (parts.length > 400) break;
  }
  return useful()
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_FOLDERS);
}

export function buildRepositoryMap(params: {
  /** The files read, whole. */
  texts: ReadonlyMap<string, string>;
  /** Every source file of the repository, read or not. */
  sourcePaths: readonly string[];
  pathTypes: ReadonlyMap<string, RepositoryPathType>;
  size: (path: string) => number;
  nameRank: ReadonlyMap<string, number>;
  resolve: ReferenceResolver;
  /** Characters. */
  budget: number;
}): RepositoryMap {
  let characters = 0;
  const linked = new Map(
    [...params.texts]
      .sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))
      .filter(
        ([, text], index) =>
          index < MAX_LINKED_FILES &&
          (characters += text.length) <= MAX_LINKED_CHARACTERS,
      ),
  );
  const links = linkFiles(linked, params.resolve);
  const paths = params.sourcePaths.filter((path) => !isManifestPath(path));
  const ranked = rankFiles({ ...params, paths, links });
  const core = new Set(ranked.slice(0, MAX_CORE_FILES));

  // Drawn again with less on it until it fits: every number must be right.
  const draw = (fileCount: number, linkCount: number, folderCount: number) => {
    const files = ranked.slice(0, fileCount);
    const shown = new Set(files);
    const folders = pickFolders({ ...params, paths, shown }).slice(
      0,
      folderCount,
    );
    const order = (a: string, b: string) =>
      folderOf(a) === folderOf(b)
        ? a < b
          ? -1
          : 1
        : folderOf(a) < folderOf(b)
          ? -1
          : 1;
    const entries = [
      ...files.sort(order),
      ...folders.map(({ path }) => path.slice(0, -1)).sort(),
    ];
    const number = new Map(entries.map((path, index) => [path, index + 1]));
    const numberOf = (path: string): number | undefined => {
      for (let at = path; at; at = folderOf(at).slice(0, -1)) {
        const found = number.get(at);
        if (found) return found;
      }
      return undefined;
    };
    const listed = (list: readonly FileLink[], own: number) => {
      const seen = new Map<number, string | undefined>();
      for (const { target, name } of list) {
        const at = numberOf(target);
        if (at && at !== own && !seen.has(at)) seen.set(at, name);
      }
      const shown = [...seen]
        .slice(0, linkCount)
        .map(([at, name]) => (name ? `${at}(${name})` : `${at}`));
      return shown.length ? ` > ${shown.join(" ")}` : "";
    };
    const lines: string[] = [];
    let folder: string | null = null;
    for (const path of files) {
      if (folderOf(path) !== folder) {
        folder = folderOf(path);
        lines.push(folder || "(root)");
      }
      const own = number.get(path)!;
      lines.push(
        `${own}${core.has(path) ? "*" : ""} ${path.slice(folder.length)}${linked.has(path) ? "" : "?"}${listed(links.get(path) ?? [], own)}`,
      );
    }
    if (folders.length) lines.push("FOLDERS");
    for (const { path, files: inside } of [...folders].sort((a, b) =>
      a.path < b.path ? -1 : 1,
    )) {
      const own = number.get(path.slice(0, -1))!;
      // What several of its files use says what the folder does.
      const together = new Map<string, FileLink>();
      for (const file of inside)
        for (const link of links.get(file) ?? []) {
          const known = together.get(link.target);
          if (known) known.weight += 1;
          else together.set(link.target, { ...link, name: undefined });
        }
      lines.push(
        `${own} ${path} ${inside.length} files${listed(
          [...together.values()].sort((a, b) => b.weight - a.weight),
          own,
        )}`,
      );
    }
    return { text: lines.join("\n"), entries, links, ranked };
  };
  let map = draw(ranked.length, MAX_LINKS_SHOWN, MAX_FOLDERS);
  for (
    let files = ranked.length, shown = MAX_LINKS_SHOWN, folders = MAX_FOLDERS;
    map.text.length > params.budget && files > 1;
  ) {
    if (shown > 4) shown--;
    else {
      files = Math.floor(files * 0.92);
      folders = Math.max(6, folders - 1);
    }
    map = draw(files, shown, folders);
  }
  return map;
}
