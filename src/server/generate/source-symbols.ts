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
// React's beginWork() is at the end of 150 KB.
const MAX_CHARACTERS = 260_000;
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

// What a file is there to do, against looking something up on the way.
const DOING =
  /^(?:accept|append|apply|authenticate|authorize|begin|bind|broadcast|build|bundle|call|claim|collect|commit|compile|complete|compute|connect|consume|convert|copy|create|decode|decrypt|deliver|deploy|detect|dispatch|download|draw|emit|encode|encrypt|enqueue|evaluate|execute|export|extract|fetch|flush|forward|generate|handle|hydrate|import|index|infer|ingest|insert|install|invoke|launch|link|listen|load|lower|match|merge|migrate|mount|new|notify|open|optimize|parse|perform|persist|play|poll|prepare|process|publish|push|query|reconcile|record|refresh|register|render|replicate|request|resolve|restore|route|run|save|scan|schedule|search|send|serialize|serve|sign|spawn|start|store|stream|submit|subscribe|sync|train|transform|translate|update|upload|validate|verify|watch|write)$/;
const BESIDE =
  /^(?:is|has|get|set|to|as|with|check|should|can|use|reset|error|assert|warn|log|debug|default|define|contains|include|includes|try|maybe|no|not|free|destroy|errorf|infof|warnf|debugf|sprintf|format)$/;

function wordsOf(name: string): string[] {
  return name
    .replace(/[_\d]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .split(" ");
}

/** Whether a name says what is done: "renderWithHooks", not "Place". */
export function saysWhat(name: string): boolean {
  return DOING.test(wordsOf(name)[0] ?? "");
}

const isWordCode = (code: number): boolean =>
  (code >= 97 && code <= 122) ||
  (code >= 65 && code <= 90) ||
  (code >= 48 && code <= 57) ||
  code === 95;

/**
 * Every name of three letters or more that is called, opened or built: before
 * "(", "::", ".", "<", "{", "!(", "/>" or ">". By hand, because a pattern for it took
 * most of the time a map takes.
 */
function eachUse(
  text: string,
  onUse: (name: string, isCalled: boolean) => void,
): void {
  const { length } = text;
  for (let at = 0; at < length;) {
    const first = text.charCodeAt(at);
    if (first !== 36 && !isWordCode(first)) {
      at++;
      continue;
    }
    const start = at++;
    let hasDollar = false;
    for (; at < length; at++) {
      const code = text.charCodeAt(at);
      if (code === 36) hasDollar = true;
      else if (!isWordCode(code)) break;
    }
    if (at - start < 3 || hasDollar || (first >= 48 && first <= 57)) continue;
    let next = at;
    while (text[next] === " " || text[next] === "\t") next++;
    const mark = text[next];
    if (
      mark === "(" ||
      mark === "." ||
      mark === "<" ||
      mark === "{" ||
      mark === ">" ||
      (mark === ":" && text[next + 1] === ":") ||
      (mark === "!" && text[next + 1] === "(") ||
      (mark === "/" && text[next + 1] === ">")
    )
      onUse(text.slice(start, at), mark === "(");
  }
}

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
  /** How sure it is that the name is that file's; links without one come last. */
  weight: number;
  /** How much the file leans on it: the names it uses there and how often. */
  strength: number;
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
  /** The rarest name of each link, and the rarest first: for hardly any code. */
  byRarity = false,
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
  const uses = new Map<
    string,
    Map<string, { called: boolean; count: number }>
  >();
  const imports = new Map<string, Set<string>>();
  const users = new Map<string, number>();
  for (const path of paths) {
    const imported = new Set<string>();
    const body = start(path).replace(IMPORT_LINE, (line) => {
      for (const [word] of line.matchAll(WORD))
        if (owners.has(word)) imported.add(word);
      return "";
    });
    const used = new Map<string, { called: boolean; count: number }>();
    eachUse(body, (name, isCalled) => {
      const known = owners.get(name);
      if (!known || known.includes(path)) return;
      const use = used.get(name);
      if (use) {
        use.count++;
        use.called ||= isCalled;
      } else used.set(name, { called: isCalled, count: 1 });
    });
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
    /** How many folders at their ends an import and a place share. */
    const shared = (from: string, root: string) => {
      const [a, b] = [from.split("/"), root.slice(0, -1).split("/")];
      let count = 0;
      while (count < b.length && a.at(-1 - count) === b.at(-1 - count)) count++;
      return count;
    };
    // "k8s.io/api/core" is staging/src/k8s.io/api/core here.
    const goNamesFrom = (root: string) => {
      let best: string[] = [];
      let most = 0;
      for (const [from, names] of goNames) {
        const count = shared(from, root);
        if (count > most) [best, most] = [names, count];
      }
      return best;
    };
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
      {
        name: string;
        isCalled: boolean;
        weight: number;
        telling: number;
        /** Over all the names: how much this file leans on that one. */
        strength: number;
      }
    >();
    const consider = (
      name: string,
      target: string,
      use: { called: boolean; count: number } | undefined,
    ) => {
      const isCalled = use?.called ?? false;
      const sure =
        (isCalled ? 1.5 : 0) +
        (isDistinctive(name) ? 1.5 : 0) -
        0.7 * Math.log2(owners.get(name)!.length);
      const isItself = plain(stemOf(target)) === plain(name);
      const weight =
        sure -
        // What half the repository uses says little, as does the file's own name.
        0.5 * Math.log2(1 + (users.get(name) ?? 1)) -
        (isItself ? 1.5 : 0);
      const [first = ""] = wordsOf(name);
      const telling = byRarity
        ? weight
        : sure +
          (DOING.test(first) ? 1.5 : BESIDE.test(first) ? -1.5 : 0) +
          0.5 * Math.log2(use?.count ?? 1) -
          0.08 * Math.max(0, name.length - 18) -
          (isItself ? 0.5 : 0);
      const strength = weight > -1 ? Math.log2(1 + (use?.count ?? 1)) : 0;
      const known = best.get(target);
      if (!known) {
        best.set(target, { name, isCalled, weight, telling, strength });
        return;
      }
      known.strength += strength;
      known.weight = Math.max(known.weight, weight);
      if (telling > known.telling)
        Object.assign(known, { name, isCalled, telling });
    };
    for (const [name, use] of used)
      for (const owner of owners.get(name)!)
        if (targets.has(owner) && (!isGo || folderOf(owner) === folder))
          consider(name, owner, use);
    for (const [, names] of goNames)
      for (const name of names)
        for (const owner of owners.get(name) ?? [])
          if (targets.has(owner) && folderOf(owner) !== folder)
            consider(name, owner, used.get(name));
    links.set(
      path,
      [...targets].map((target) => {
        const found = best.get(target);
        if (!found || found.weight <= -1)
          return { target, weight: -2, strength: 0 };
        const { name, isCalled, weight, strength } = found;
        return { target, name, isCalled, weight, strength };
      }),
    );
  }
  // What everything uses (strings, logging) says little about any one file.
  const usedBy = new Map<string, number>();
  for (const list of links.values())
    for (const { target } of list)
      usedBy.set(target, (usedBy.get(target) ?? 0) + 1);
  const worth = ({ target, strength, weight }: FileLink) =>
    byRarity ? weight : strength - 0.6 * Math.log2(usedBy.get(target)!);
  for (const [path, list] of links)
    links.set(
      path,
      list
        .sort(
          (a, b) =>
            worth(b) - worth(a) ||
            b.weight - a.weight ||
            (a.target < b.target ? -1 : 1),
        )
        .slice(0, MAX_LINKS_PER_FILE),
    );
  return links;
}
