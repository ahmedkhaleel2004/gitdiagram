import type { ReferenceResolver } from "./source-references";

// The most telling name each read file uses from another. An import says two
// files are related; "BasicAuth" or "load_config" says how, in two tokens, where
// an excerpt of the call costs a hundred. Found by comparing the names a file
// declares with the ones the other uses outside its imports.
const DECLARATIONS = [
  /\b(?:class|struct|enum|interface|trait|protocol|actor|record|module)[\t ]+([A-Z]\w{2,})/g,
  /\btype[\t ]+([A-Z]\w{2,})[\t ]+(?:struct|interface|func)\b/g,
  /\b(?:def|fn|func|function|fun)[\t ]+(?:self\.|\([^)\n]*\)[\t ]*)?([A-Za-z_]\w{2,})/g,
  /^[\t ]*export[\t ]+(?:default[\t ]+)?(?:const|let|var)[\t ]+([A-Za-z_$]\w{2,})/gm,
];
// The bounds keep a hostile or generated file from taking quadratic time.
const C_SOURCE = /\.(?:c|cc|cpp)$/i;
const C_FUNCTION =
  /^(?!static\b)[A-Za-z_][\w\t *]{0,80}?[\t *\n]([a-z_]\w{3,60})\([^;{}]{0,600}\)\s{0,8}\{/gm;
const IMPORT_LINE =
  /^[\t ]*(?:import\b|from\b|use\b|using\b|#[\t ]*include\b|require|export\b[^\n]*\bfrom\b|\}[\t ]*from\b|package\b)[^\n]*$/gm;
const USE = /(?<![\w$])([A-Za-z_$]\w{2,})(?=[\t ]*(\(|::|\.|<|\{|!\(|\/>|>))/g;
// The start of a huge file is enough to name what it uses. Reading all of the
// thirty largest files of a big repository took a quarter of a second here.
const MAX_CHARACTERS = 120_000;
// Languages that use a neighbour's names without importing them.
const IMPORTLESS = /\.(?:go|c|cc|cpp|rb)$/i;

const MAX_LINKS_PER_FILE = 40;
// A module file that hands on what its neighbours declare.
const BARREL = /(?:^|\/)(?:index|mod|lib|__init__)\.(?!html?$)[^/]+$/i;
const WORD = /[A-Za-z_$][\w$]{2,}/g;
// Go names the package at every use: proxy.NewManager(...).
const GO_USE = /(?<![\w.])([A-Za-z_]\w*)\.([A-Z]\w*)/g;
const GO_IMPORT =
  /^[\t ]*(?:import[\t ]+)?(?:([A-Za-z_]\w*)[\t ]+)?"([^"\n]+)"/gm;

/** "BasicAuth" or "load_config" says something; "url" or "read" does not. */
function isDistinctive(name: string): boolean {
  return /^[A-Z]|[a-z][A-Z]|_/.test(name);
}

function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

function extensionOf(path: string): string {
  return path.slice(path.lastIndexOf("."));
}

export interface FileLink {
  /** A file, or a folder where no file is known. */
  target: string;
  /** The most telling name used from it. */
  name?: string;
  /** Whether that name is called, not only mentioned. */
  isCalled?: boolean;
  /** How much the name says; links without one come last. */
  weight: number;
}

/** The weight of a link whose name could be anyone's ("post", "Stop"). */
export const WEAK_LINK = 0.5;

/** For each Go import, the names used from it: "x/pkg/proxy" -> NewManager. */
function goNamesByImport(text: string): Array<[string, string[]]> {
  const byPackage = new Map<string, string[]>();
  for (const match of text.matchAll(GO_USE)) {
    const names = byPackage.get(match[1]!);
    if (names) names.push(match[2]!);
    else byPackage.set(match[1]!, [match[2]!]);
  }
  return Array.from(text.matchAll(GO_IMPORT), (match) => {
    const last = match[2]!.split("/").at(-1)!;
    // The package of ".../go-toml" is usually "toml", of ".../v2" the one before.
    const names =
      byPackage.get(match[1] ?? last) ??
      byPackage.get(last.split(/[-.]/).at(-1)!) ??
      [];
    return [match[2]!, [...new Set(names)]];
  });
}

function stemOf(path: string): string {
  return path.slice(folderOf(path).length).split(".")[0]!;
}

/** Lower case and without underscores: feed_manager declares FeedManager. */
function plain(name: string): string {
  return name.replace(/[_-]/g, "").toLowerCase();
}

/**
 * Which files use which, the most telling link of each first. An import often
 * names a package, a folder or a module file that only hands things on
 * ("proxy", "@trpc/server", "__init__.py"): the file that declares what is used
 * from there is the one that is linked. So is a neighbour used without an
 * import (a Go package, C, Ruby).
 */
export function linkFiles(
  files: ReadonlyMap<string, string>,
  resolve: ReferenceResolver,
): Map<string, FileLink[]> {
  // Files arrive in the order GitHub answers; the prompt must not depend on it.
  const paths = [...files.keys()].sort();
  const owners = new Map<string, string[]>();
  const start = (path: string) => files.get(path)!.slice(0, MAX_CHARACTERS);
  for (const path of paths) {
    const declared = new Set<string>();
    for (const pattern of C_SOURCE.test(path) ? [C_FUNCTION] : DECLARATIONS)
      for (const match of start(path).matchAll(pattern))
        declared.add(match[1]!);
    for (const name of declared) {
      const known = owners.get(name);
      if (known) known.push(path);
      else owners.set(name, [path]);
    }
  }

  // The names of other files each one uses, and whether it calls them.
  const uses = new Map<string, Map<string, boolean>>();
  const imports = new Map<string, Set<string>>();
  const users = new Map<string, number>();
  for (const path of paths) {
    const imported = new Set<string>();
    const body = start(path).replace(IMPORT_LINE, (line) => {
      for (const [word] of line.matchAll(WORD))
        if (owners.has(word)) imported.add(word);
      return "";
    });
    const used = new Map<string, boolean>();
    for (const [, name, after] of body.matchAll(USE)) {
      const known = owners.get(name!);
      if (!known || known.includes(path)) continue;
      used.set(name!, Boolean(used.get(name!)) || after === "(");
    }
    for (const name of used.keys()) users.set(name, (users.get(name) ?? 0) + 1);
    uses.set(path, used);
    imports.set(path, imported);
  }

  const links = new Map<string, FileLink[]>();
  for (const path of paths) {
    const used = uses.get(path)!;
    const imported = imports.get(path)!;
    const folder = folderOf(path);
    const extension = extensionOf(path);
    const isGo = extension === ".go";
    const goNames = isGo ? goNamesByImport(start(path)) : [];
    const goNamesFrom = (root: string) =>
      goNames.find(([from]) => `${from}/`.endsWith(`/${root}`))?.[1] ?? [];
    /** The files under `root` that alone declare something this one uses. */
    const declaring = (root: string): Set<string> => {
      const found = new Set<string>();
      for (const name of isGo ? goNamesFrom(root) : imported) {
        const inside = (owners.get(name) ?? []).filter(
          (owner) => owner.startsWith(root) && owner !== path,
        );
        if (inside.length === 1) found.add(inside[0]!);
      }
      return found;
    };
    const targets = new Set<string>();
    for (const target of resolve(path, files.get(path)!)) {
      const root = files.has(target)
        ? BARREL.test(target) && folderOf(target) !== folder
          ? folderOf(target)
          : null
        : /\.[^/]+$/.test(target)
          ? null
          : `${target}/`;
      const behind = root ? declaring(root) : null;
      if (behind?.size) for (const file of behind) targets.add(file);
      else targets.add(target);
    }
    if (IMPORTLESS.test(path))
      for (const name of used.keys()) {
        const known = owners.get(name)!;
        // Go declares a name once in a package, whatever others do.
        const target = isGo
          ? known.find((other) => folderOf(other) === folder)
          : known.length === 1
            ? known[0]
            : undefined;
        if (!target || name.length <= 4) continue;
        if (extensionOf(target) !== extension) continue;
        // Ruby finds FeedManager in feed_manager.rb. Any other name may be the
        // language's own ("Process") or one that several files add to.
        if (extension === ".rb" && plain(name) !== plain(stemOf(target)))
          continue;
        targets.add(target);
      }
    targets.delete(path);

    const best = new Map<
      string,
      { name: string; isCalled: boolean; weight: number }
    >();
    const consider = (name: string, target: string, called: boolean) => {
      const weight =
        (called ? 1.5 : 0) +
        (isDistinctive(name) ? 1.5 : 0) -
        // What half the repository uses, or many files declare, says little.
        0.5 * Math.log2(1 + (users.get(name) ?? 1)) -
        0.7 * Math.log2(owners.get(name)!.length) -
        // As does the file's own name.
        (plain(stemOf(target)) === plain(name) ? 1.5 : 0);
      const known = best.get(target);
      if (!known || weight > known.weight)
        best.set(target, { name, isCalled: called, weight });
    };
    for (const [name, called] of used)
      for (const owner of owners.get(name)!)
        if (targets.has(owner) && (!isGo || folderOf(owner) === folder))
          consider(name, owner, called);
    for (const [, names] of goNames)
      for (const name of names)
        for (const owner of owners.get(name) ?? [])
          if (targets.has(owner) && folderOf(owner) !== folder)
            consider(name, owner, Boolean(used.get(name)));
    links.set(
      path,
      [...targets]
        .map((target) => {
          const found = best.get(target);
          return found && found.weight > -1
            ? { target, ...found }
            : { target, weight: -2 };
        })
        .sort((a, b) => b.weight - a.weight || (a.target < b.target ? -1 : 1))
        .slice(0, MAX_LINKS_PER_FILE),
    );
  }
  return links;
}
