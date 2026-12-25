import type { RepositoryPathType } from "./github";
import { leadingFiles, type Lead } from "./folder-lead";
import { isManifestPath } from "./repository-context";
import { copiedFolders, isFiller } from "./repository-shape";
import type { ReferenceResolver } from "./source-references";
import { linkFiles, saysWhat, type FileLink } from "./source-symbols";

// The map of a repository the model draws from: its most important files and
// folders, numbered, each with what it uses and by what name. Everything on it
// is computed from the code. The model answers with the numbers, so a node
// cannot name a wrong or a missing file.

const MAX_ENTRIES = 46;
const MIN_ENTRIES = 8;
const MAX_CORE_ENTRIES = 20;
const MAX_LINKS_SHOWN = 5;
// Finding the links of a huge repository is work: its largest files do.
const MAX_LINKED_FILES = 1_500;
const MAX_LINKED_CHARACTERS = 8_000_000;

// Widely used for their declarations, not their behavior.
const SUPPORTING_FILE =
  /(?:^|\/)(?:types?|constants?|utils?|helpers?|errors?|[^/]*Error)\.[^/]+$/i;
const DECLARATION_FILE = /\.d\.[cm]?ts$/i;
// A module file names its siblings, unless it is large enough to be the module.
const MODULE_FILE = /(?:^|\/)(?:index|mod|__init__)\.(?!html?$)[^/]+$/i;
const MIN_MODULE_BYTES = 6_000;
const TOOLING =
  /(?:^|\/)(?:scripts?|tools?|hack|ci|build|build-logic|evals?|experiments?)\/|\.config\.[^/]+$|(?:^|\/)schema\.rb$/i;
// Beside the product, not in it.
const COMPANION =
  /(?:^|\/)[^/]*(?:devtools|debug-tools|test-renderer|noop|eslint|codemod|create-[^/]*app|website|marketing|storybook|i18n|localization|telemetry|icons?)[^/]*\/|(?:^|\/)(?:www|learn|public|static)\//i;
const PROJECT =
  /(?:^|\/)(?:package\.json|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|build\.gradle(?:\.kts)?|pom\.xml|mix\.exs|composer\.json|Gemfile|CMakeLists\.txt|Dockerfile|[^/]+\.csproj)$/;
// Used by this much of the other parts, a place is their common ground: Django's
// utils (96%), Kubernetes' API machinery (79%), React's shared (57%).
const MAX_PROGRAM_DEPTH = 2;
const MIN_PROGRAM_FILES = 5;
const COMMON_SHARE = 0.5;
const MIN_PARTS_WITH_COMMONS = 20;
// A file that was not read beside ones that were: nobody saw what it does.
const UNREAD = 0.4;
const MANY_READ = 100;
const FILLER = 0.01;
/** How much a tree that is there twice still says. */
const COPY = 0.1;

export interface RepositoryMap {
  text: string;
  /** What each number stands for: entries[0] is number 1. */
  entries: string[];
  links: ReadonlyMap<string, readonly FileLink[]>;
  /** The folders of its programs and packages: those with a manifest. */
  projects: string[];
  /** The places on it that most other parts use: arrows into them say little. */
  commons: string[];
  /** The files that could stand for each folder on it, the best first. */
  leads: ReadonlyMap<string, Lead[]>;
  /** Hardly any code (readingRules in repository-context.ts). */
  isSmall: boolean;
  /** The files, most important first. */
  ranked: string[];
}

function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/** The folders around a path that are high enough to be a program's. */
function outerFolders(path: string): string[] {
  const folders: string[] = [];
  let cut = path.indexOf("/");
  while (cut >= 0 && folders.length < MAX_PROGRAM_DEPTH) {
    folders.push(path.slice(0, cut));
    cut = path.indexOf("/", cut + 1);
  }
  return folders;
}

/**
 * How much of the explanation a file deserves. Measured on 46 repositories whose
 * core modules were listed by hand: size says most, then how much uses it; a
 * name says little (experiments/diagram-map/ranking.py).
 */
function weighFile(params: {
  path: string;
  size: number;
  users: number;
  uses: number;
  /** Position in the ranking by name (rankSourcePaths). */
  nameRank: number;
  isFiller: boolean;
  isUnread: boolean;
}): number {
  const { path, size } = params;
  let weight =
    (1 + size / 1000) ** 0.8 *
    (1 + params.users) ** 0.5 *
    (1 + params.uses) ** 0.3 *
    Math.exp(-0.8 * (Math.min(200, params.nameRank) / 200));
  if (MODULE_FILE.test(path) && size < MIN_MODULE_BYTES) weight *= 0.05;
  if (SUPPORTING_FILE.test(path)) weight *= 0.6;
  if (DECLARATION_FILE.test(path)) weight *= 0.03;
  if (params.isFiller) weight *= FILLER;
  if (params.isUnread) weight *= UNREAD;
  if (TOOLING.test(path)) weight *= 0.05;
  if (COMPANION.test(path)) weight *= 0.2;
  return weight;
}

/** Whether one link's name says more than another's of what is done there. */
function tellsMore(link: FileLink, other: FileLink): boolean {
  const [says, said] = [link, other].map(
    ({ name }) => name !== undefined && saysWhat(name),
  );
  return says === said ? link.strength > other.strength : Boolean(says);
}

interface Place {
  /** A file, or a folder with "/" at its end. */
  path: string;
  /** What of the repository it stands for. */
  files: string[];
  /** Its part of the explanation, the whole being 1. */
  share: number;
  /** The files of a folder that have no place of their own. */
  isRest?: boolean;
}

// Below 1, a part twice the size of another gets less than twice the places.
const BALANCE = 0.75;

/**
 * Divides the places on the map among the parts of the repository, from its
 * root down: every folder gets a share by the weight of what is in it, and hands
 * it on. Ranking all files in one list gave React's compiler, one package of
 * thirty, a third of the places and Next.js's copies of webpack the most.
 */
function sharePlaces(
  files: readonly string[],
  weights: ReadonlyMap<string, number>,
  count: number,
  /** Folders that repeat another one ("legacy/src/"): one place at most. */
  copies: ReadonlySet<string>,
  /** Files that get no place of their own. */
  unnamed: ReadonlySet<string>,
): Place[] {
  type Part = { path: string; files: string[]; weight: number };
  const weigh = (list: readonly string[]) =>
    list.reduce((sum, path) => sum + weights.get(path)!, 0);
  const open = (folder: string, inside: readonly string[]): Part[] => {
    const parts = new Map<string, string[]>();
    for (const path of inside) {
      const cut = path.indexOf("/", folder.length);
      const part = cut < 0 ? path : path.slice(0, cut + 1);
      const list = parts.get(part);
      if (list) list.push(path);
      else parts.set(part, [path]);
    }
    return Array.from(parts, ([path, list]) => ({
      path,
      files: list,
      weight: weigh(list) * (copies.has(path) ? COPY : 1),
    }));
  };
  const places: Place[] = [];
  const divide = (part: Part, slots: number, share: number): void => {
    if (!part.path.endsWith("/") && part.path) {
      places.push({ path: part.path, files: part.files, share });
      return;
    }
    if (copies.has(part.path)) {
      places.push({ path: part.path, files: part.files, share });
      return;
    }
    const inside = open(part.path, part.files).sort(
      (a, b) => b.weight - a.weight || (a.path < b.path ? -1 : 1),
    );
    if (inside.length === 1) return divide(inside[0]!, slots, share);
    if (slots < 2 && part.path) {
      // One file that is most of its folder says more than the folder.
      const main = [...part.files].sort(
        (a, b) => weights.get(b)! - weights.get(a)!,
      )[0]!;
      const isMain =
        !unnamed.has(main) && weights.get(main)! > 0.5 * part.weight;
      places.push({
        path: isMain ? main : part.path,
        files: isMain ? [main] : part.files,
        share,
      });
      return;
    }
    const worth = inside.map(({ weight }) => weight ** BALANCE);
    const total = worth.reduce((sum, value) => sum + value, 0);
    const given = inside.map(() => 0);
    const room = inside.map(({ path, files: list }) =>
      copies.has(path) ? 1 : unnamed.has(path) ? 0 : list.length,
    );
    // One place at a time to whoever is furthest below its share.
    for (let left = slots; left > 0; left--) {
      let next = -1;
      let need = 0;
      for (let i = 0; i < inside.length; i++) {
        if (given[i]! >= room[i]!) continue;
        const wanted = worth[i]! / (given[i]! + 0.5);
        if (wanted > need) [next, need] = [i, wanted];
      }
      if (next < 0) break;
      given[next]!++;
    }
    // Many small parts beside the ones shown: the folder stands for them.
    const left = inside.filter((_, i) => !given[i]);
    const rest = left.flatMap(({ files: list }) => list);
    const isLarge =
      part.path !== "" && rest.length > 2 && weigh(rest) > 0.25 * part.weight;
    if (isLarge) {
      const last = given.reduce(
        (found, value, i) => (value === 1 ? i : found),
        -1,
      );
      if (last >= 0 && given.some((value, i) => value && i !== last)) {
        given[last] = 0;
        rest.push(...inside[last]!.files);
      }
      places.push({
        path: part.path,
        files: rest,
        share: (share * weigh(rest) ** BALANCE) / total,
        isRest: true,
      });
    }
    inside.forEach((child, i) => {
      if (given[i]) divide(child, given[i]!, (share * worth[i]!) / total);
    });
  };
  if (files.length)
    divide({ path: "", files: [...files], weight: weigh(files) }, count, 1);
  return places;
}

/**
 * The files of a repository with hardly any code, whose code is shown beside the
 * map: the most important first, and of one folder not all before the others.
 */
function rankFew(
  paths: readonly string[],
  params: {
    size: (path: string) => number;
    nameRank: ReadonlyMap<string, number>;
  },
  users: ReadonlyMap<string, number>,
  links: ReadonlyMap<string, readonly FileLink[]>,
): string[] {
  const left = paths
    .map((path) => {
      const size = params.size(path);
      const score =
        Math.log(1 + size / 1000) +
        0.5 * Math.log(1 + (users.get(path) ?? 0)) +
        0.4 * Math.log(1 + (links.get(path)?.length ?? 0)) -
        0.4 * path.split("/").length -
        1.5 * (Math.min(200, params.nameRank.get(path) ?? 200) / 200) -
        (MODULE_FILE.test(path) && size < MIN_MODULE_BYTES ? 3 : 0) -
        (SUPPORTING_FILE.test(path) || DECLARATION_FILE.test(path) ? 0.5 : 0) -
        (TOOLING.test(path) ? 3 : 0);
      return { path, folder: folderOf(path), score };
    })
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  const taken = new Map<string, number>();
  const ranked: string[] = [];
  while (left.length) {
    const worth = left.map(
      ({ folder, score }) =>
        score - 0.3 * Math.log(1 + (taken.get(folder) ?? 0)),
    );
    const [next] = left.splice(worth.indexOf(Math.max(...worth)), 1);
    ranked.push(next!.path);
    taken.set(next!.folder, (taken.get(next!.folder) ?? 0) + 1);
  }
  return ranked;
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
  /** Hardly any code: everything is on it, with every name. */
  isSmall?: boolean;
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
  const links = linkFiles(linked, params.resolve, params.isSmall);
  const paths = params.sourcePaths.filter((path) => !isManifestPath(path));
  const users = new Map<string, number>();
  for (const list of links.values())
    for (const { target } of list)
      users.set(target, (users.get(target) ?? 0) + 1);
  const size = params.size;
  const filler = new Set(
    params.isSmall
      ? []
      : paths.filter((path) =>
          isFiller(path, size(path), params.texts.get(path)),
        ),
  );
  const copies = new Set(
    params.isSmall
      ? []
      : copiedFolders(paths, size).map((folder) => `${folder}/`),
  );
  // Not read, and nothing that was read uses it: a table, most likely. With only
  // the few files read one by one that would be nearly every file.
  const unnamed = new Set(
    params.isSmall || params.texts.size < MANY_READ
      ? []
      : paths.filter((path) => !params.texts.has(path) && !users.has(path)),
  );
  const usersOf = new Map<string, string[]>();
  for (const [file, list] of links)
    for (const { target } of list) {
      const known = usersOf.get(target);
      if (known) known.push(file);
      else usersOf.set(target, [file]);
    }
  const weights = new Map(
    paths.map((path) => [
      path,
      weighFile({
        path,
        size: params.size(path),
        users: users.get(path) ?? 0,
        uses: links.get(path)?.length ?? 0,
        nameRank: params.nameRank.get(path) ?? 200,
        isFiller: filler.has(path),
        isUnread:
          !params.isSmall && params.texts.size > 0 && !params.texts.has(path),
      }),
    ]),
  );

  const projects = [
    ...new Set(
      [...params.pathTypes.keys()].flatMap((path) =>
        PROJECT.test(path) && !TOOLING.test(path)
          ? [folderOf(path).slice(0, -1)]
          : [],
      ),
    ),
  ];

  // Counted once by folder, not once per project: DefinitelyTyped has 9,000
  // projects among 39,000 files.
  const filesIn = new Map<string, number>();
  for (const path of paths)
    for (const folder of outerFolders(path))
      filesIn.set(folder, (filesIn.get(folder) ?? 0) + 1);
  const imported = new Set<string>();
  for (const [file, list] of links)
    for (const { target } of list)
      // A target can be a project's folder itself.
      for (const folder of outerFolders(`${target}/`))
        if (!file.startsWith(`${folder}/`)) imported.add(folder);
  // Those that nothing else imports, and that are not tests or tooling.
  const programs = projects.filter(
    (root) =>
      root &&
      root.split("/").length <= MAX_PROGRAM_DEPTH &&
      !COMPANION.test(`${root}/`) &&
      (filesIn.get(root) ?? 0) >= MIN_PROGRAM_FILES &&
      !imported.has(root),
  );

  const leadsOf = new Map<string, Lead[]>();
  const leadsIn = ({ path, files }: Place): Lead[] => {
    if (params.isSmall || !path.endsWith("/") || copies.has(path)) return [];
    const key = `${path} ${files.length}`;
    let found = leadsOf.get(key);
    if (!found) {
      found = leadingFiles({
        folder: path,
        files,
        size,
        users: usersOf,
        links,
        isFiller: (file) => filler.has(file) || DECLARATION_FILE.test(file),
      });
      leadsOf.set(key, found);
    }
    return found;
  };
  // Drawn again with less on it until it fits: every number must be right.
  const draw = (count: number, linkCount: number) => {
    const places = sharePlaces(paths, weights, count, copies, unnamed).sort(
      (a, b) => (a.path < b.path ? -1 : 1),
    );
    const byShare = [...places].sort((a, b) => b.share - a.share);
    const core = new Set(
      byShare
        .filter(({ path }) => !copies.has(path))
        .slice(0, MAX_CORE_ENTRIES)
        .map(({ path }) => path),
    );
    // A small program beside a large one (a server that runs the models) is a
    // part of how it works, however little code it has.
    for (const root of programs) {
      const own = byShare.filter(({ path }) => path.startsWith(`${root}/`));
      if (own[0] && !own.some(({ path }) => core.has(path)))
        core.add(own[0].path);
    }
    // The files of a folder stand together, before what is deeper.
    const headingOf = ({ path, isRest }: Place) =>
      isRest ? path : folderOf(path.replace(/\/$/, ""));
    const headings = [...new Set(places.map(headingOf))].sort();
    const ordered = headings.flatMap((heading) =>
      places.filter((place) => headingOf(place) === heading),
    );
    const entries = ordered.map(({ path }) => path.replace(/\/$/, ""));
    const number = new Map(entries.map((path, index) => [path, index + 1]));
    const known = new Map<string, number | undefined>();
    const numberOf = (path: string): number | undefined => {
      if (known.has(path)) return known.get(path);
      let found: number | undefined;
      for (let at = path; at && !found; at = folderOf(at).slice(0, -1))
        found = number.get(at);
      known.set(path, found);
      return found;
    };
    const usedBy = new Map<number, Set<number>>();
    const speaking = new Set<number>();
    for (const [file, list] of links) {
      const from = numberOf(file);
      if (!from || !list.length) continue;
      speaking.add(from);
      for (const { target } of list) {
        const to = numberOf(target);
        if (!to || to === from) continue;
        const parts = usedBy.get(to);
        if (parts) parts.add(from);
        else usedBy.set(to, new Set([from]));
      }
    }
    const commons = new Set(
      entries.length < MIN_PARTS_WITH_COMMONS
        ? []
        : [...usedBy].flatMap(([at, parts]) =>
            parts.size >= COMMON_SHARE * (speaking.size - 1) ? [at] : [],
          ),
    );
    // What a part leans on, but few others do, says most about it.
    const listed = (list: readonly FileLink[], own: number) => {
      const seen = new Map<number, { strength: number; link: FileLink }>();
      for (const link of list) {
        const at = numberOf(link.target);
        if (!at || at === own || commons.has(at)) continue;
        const known = seen.get(at);
        if (!known) seen.set(at, { strength: link.strength, link });
        else {
          known.strength += link.strength;
          if (!params.isSmall && tellsMore(link, known.link)) known.link = link;
        }
      }
      const shown = [...seen]
        .map(([at, { strength, link }]) => {
          const name =
            link.name && (params.isSmall || saysWhat(link.name))
              ? link.name
              : null;
          const worth =
            Math.log2(1 + strength) +
            (name ? 1.5 : 0) -
            Math.log2(1 + usedBy.get(at)!.size);
          return { at, name, worth: params.isSmall ? 0 : worth };
        })
        .sort((x, y) => y.worth - x.worth)
        .slice(0, linkCount)
        .map(({ at, name }) => (name ? `${at}(${name})` : `${at}`));
      return `${commons.has(own) ? " < most" : ""}${shown.length ? ` > ${shown.join(" ")}` : ""}`;
    };
    const lines: string[] = [];
    let heading: string | null = null;
    ordered.forEach((place, index) => {
      if (headingOf(place) !== heading) {
        heading = headingOf(place);
        lines.push(heading || "(root)");
      }
      const own = `${index + 1}${core.has(place.path) ? "*" : ""}`;
      if (!place.path.endsWith("/")) {
        lines.push(
          `${own} ${place.path.slice(heading.length)}${linked.has(place.path) ? "" : "?"}${listed(links.get(place.path) ?? [], index + 1)}`,
        );
        return;
      }
      lines.push(
        `${own} ${place.isRest ? "the rest," : place.path.slice(heading.length)} ${place.files.length} files${listed(
          place.files.flatMap((file) => links.get(file) ?? []),
          index + 1,
        )}`,
      );
    });
    const ranked = params.isSmall
      ? rankFew(entries, params, users, links)
      : byShare.flatMap(({ path }) => (path.endsWith("/") ? [] : [path]));
    return {
      text: lines.join("\n"),
      entries,
      links,
      projects,
      isSmall: Boolean(params.isSmall),
      leads: new Map(
        places.flatMap((place) => {
          const leads = leadsIn(place);
          return leads.length
            ? [[place.path.slice(0, -1), leads] as const]
            : [];
        }),
      ),
      commons: [...commons].map((at) => entries[at - 1]!),
      ranked,
    };
  };
  let shown = MAX_LINKS_SHOWN;
  let count = MAX_ENTRIES;
  let map = draw(count, shown);
  while (map.text.length > params.budget && count > MIN_ENTRIES) {
    if (shown > 4) shown--;
    else {
      const fitting = (count * params.budget) / map.text.length;
      count = Math.max(MIN_ENTRIES, Math.min(count - 1, Math.ceil(fitting)));
    }
    map = draw(count, shown);
  }
  return map;
}
