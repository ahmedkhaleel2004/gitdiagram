import type { FileLink } from "./source-symbols";

// Which file a folder's box opens. "Kubelet" is 305 files and kubelet.go: a
// reader who opens the box wants that one. "Controllers" are 324 files and no one
// of them: that box stays a folder.

export interface Lead {
  path: string;
  score: number;
}

const ENTRY =
  /^(?:main|app|server|application|program|cli|core|engine|root|client|api|manager|service|router|routes|handler|runtime|session|store)$/;
const MODULE = /^(?:index|mod|lib|init|package|types?)$/;
const ASIDE =
  /(?:^|[_.-]|[a-z](?=[A-Z]))(?:utils?|helpers?|types?|constants?|errors?|config|common|shared|mocks?|testing|legacy|deprecated)$/i;
const MAX_LEADS = 10;
/** What a file's name can add at most. */
const MOST_BY_NAME = 4;
const MAX_BEHIND = 3.5;
function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.slice(
    0,
    name.indexOf(".", 1) < 0 ? undefined : name.indexOf(".", 1),
  );
}

function nameOf(folder: string): string {
  return folder.split("/").filter(Boolean).at(-1) ?? "";
}

function wordsIn(text: string): string[] {
  return text
    .replace(/[^A-Za-z]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .split(" ")
    .filter(Boolean);
}

const rootOf = (word: string) =>
  word.length > 4 ? word.replace(/(?:ies|es|s|er|or|ing)$/, "") : word;

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The files of a folder that could stand for it, the best first: what others
 * come in by, what bears its name, what is large and not deep inside.
 */
export function leadingFiles(params: {
  /** The folder, with "/" at its end. */
  folder: string;
  files: readonly string[];
  size: (path: string) => number;
  /** The files that use each file. */
  users: ReadonlyMap<string, readonly string[]>;
  links: ReadonlyMap<string, readonly FileLink[]>;
  /** Generated files and tables: never what matters. */
  isFiller: (path: string) => boolean;
}): Lead[] {
  const inside = new Set(params.files);
  const segments = params.folder.split("/").filter(Boolean);
  // "src" and "internal" name nothing: the folder above them does.
  const called = segments.filter(
    (name) =>
      !/^(?:src|lib|pkg|internal|app|core|main|java|kotlin|com|org)$/i.test(
        name,
      ),
  );
  const name = called.at(-1) ?? segments.at(-1) ?? "";
  const names = new Set([name, ...called.slice(-2, -1)].map(plain));
  const about = new Set(wordsIn(name).map(rootOf));
  const byWeight = params.files
    .flatMap((path) => {
      if (params.isFiller(path)) return [];
      let outside = 0;
      for (const user of params.users.get(path) ?? [])
        if (!inside.has(user)) outside++;
      let depth = 0;
      for (let at = params.folder.length; ; depth++) {
        at = path.indexOf("/", at) + 1;
        if (!at) break;
      }
      const score =
        Math.log2(1 + params.size(path) / 1000) +
        Math.log2(1 + outside) +
        0.4 * Math.log2(1 + (params.links.get(path)?.length ?? 0)) -
        0.6 * depth;
      return [{ path, score }];
    })
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  // Reading names takes longer than weighing: only those a name could lift.
  const enough = (byWeight[MAX_LEADS]?.score ?? 0) - MOST_BY_NAME;
  return byWeight
    .filter(({ score }) => score >= enough)
    .map(({ path, score }) => {
      const stem = stemOf(path);
      const own = plain(stem);
      const isShared = wordsIn(stem).some((word) => about.has(rootOf(word)));
      return {
        path,
        score:
          score +
          (names.has(own) ? 3 : isShared ? 1.2 : 0) +
          (ENTRY.test(own) ? 1 : 0) -
          (MODULE.test(own) && params.size(path) < 6_000 ? 3 : 0) -
          (ASIDE.test(
            path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""),
          )
            ? 4
            : 0),
      };
    })
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
    .slice(0, MAX_LEADS);
}

// Below this no file says enough to stand for its folder, and it has to be this
// far ahead of the next one, unless it bears the folder's name.
const CLEAR = 6;
const AHEAD = 1;
const FAR = 1.8;

/** Whether the first of these files is what a reader means by the folder. */
export function isLed(folder: string, leads: readonly Lead[]): boolean {
  const [first, second] = leads;
  if (!first || first.score < CLEAR) return false;
  return (
    !second ||
    first.score - second.score >= AHEAD ||
    plain(stemOf(first.path)) === plain(nameOf(folder))
  );
}

/**
 * The file a folder's box opens when its name leaves no doubt: kubelet.go in
 * kubelet/, or pipeline.rs in react_compiler/ for the "Compiler pipeline". Null
 * for the rest: the model picks those itself, and it knows these projects.
 */
export function namedLead(
  folder: string,
  leads: readonly Lead[],
  label: string,
): string | null {
  const [best, second] = leads;
  if (!best) return null;
  const known = new Set(wordsIn(folder).map(rootOf));
  // What the label says beyond the folder's own words.
  const said = wordsIn(label)
    .map(rootOf)
    .filter((word) => !known.has(word));
  const names = [nameOf(folder), label].map(plain);
  const found = leads.find(({ path }) => {
    const stem = stemOf(path);
    const words = new Set(wordsIn(stem).map(rootOf));
    return (
      names.includes(plain(stem)) ||
      (said.length > 0 && said.every((word) => words.has(word)))
    );
  });
  // One that hardly anything uses only happens to have the name.
  if (found && best.score - found.score < MAX_BEHIND) return found.path;
  // Far ahead of every other one: runner.go for the "Runner discovery".
  return !isMany(label) &&
    best.score >= CLEAR &&
    (!second || best.score - second.score >= FAR)
    ? best.path
    : null;
}

/** "API controllers" are many; "Retrieval pipeline" is one. */
function isMany(label: string): boolean {
  return /[^s]s$/i.test(label.trim());
}

/**
 * Whether a file may stand for a part of this name. deployment.ts is one of the
 * "API controllers", not all of them.
 */
export function mayLead(path: string, label: string): boolean {
  if (!isMany(label)) return true;
  const words = new Set(wordsIn(stemOf(path)).map(rootOf));
  return wordsIn(label).some((word) => words.has(rootOf(word)));
}
