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
  /(?:^|[_.-]|[a-z](?=[A-Z]))(?:utils?|helpers?|types?|constants?|errors?|exceptions?|dto|entity|module|config|common|shared|mocks?|testing|legacy|deprecated)$/i;
// Folders that say what kind of code is inside, not which part of it: what leads
// client/src/ leads client/. tasks/ in it is a part, and has a lead of its own.
const HOLDER =
  /^(?:src|lib|pkg|internal|app|core|main|java|kotlin|com|org|common|shared|base|python|js|ts|browser|node|server|client|backend|frontend|services?|controllers?|runtime|v\d+)$/i;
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

/** auth.exception.ts and stream_utils.py stand beside what matters. */
function isAside(path: string): boolean {
  return ASIDE.test(
    path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, ""),
  );
}

function nameOf(folder: string): string {
  return folder.split("/").filter(Boolean).at(-1) ?? "";
}

export function wordsIn(text: string): string[] {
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
  const called = segments.filter((segment) => !HOLDER.test(segment));
  const name = called.at(-1) ?? segments.at(-1) ?? "";
  const names = new Set([name, ...called.slice(-2, -1)].map(plain));
  const about = new Set(wordsIn(name).map(rootOf));
  const byWeight = params.files
    .flatMap((path) => {
      if (params.isFiller(path)) return [];
      const between = path.slice(params.folder.length).split("/").slice(0, -1);
      // What leads tasks/ in a folder does not lead the folder.
      if (
        between.some(
          (segment) => !HOLDER.test(segment) && !names.has(plain(segment)),
        )
      )
        return [];
      let outside = 0;
      for (const user of params.users.get(path) ?? [])
        if (!inside.has(user)) outside++;
      const score =
        Math.log2(1 + params.size(path) / 1000) +
        Math.log2(1 + outside) +
        0.4 * Math.log2(1 + (params.links.get(path)?.length ?? 0)) -
        0.6 * between.length;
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
          (isAside(path) ? 4 : 0),
      };
    })
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
    .slice(0, MAX_LEADS);
}

// Below this no file says enough to stand for its folder, and it has to be this
// far ahead of the next one, unless its name says what the box is.
const CLEAR = 6;
const FAR = 1.8;

/**
 * The file a folder's box opens: kubelet.go of kubelet/, or pipeline.rs of
 * react_compiler/ for the "Compiler pipeline". Null where the folder is many
 * equals: one controller is not "Workload controllers".
 */
export function leadOf(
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
  const candidates = leads.filter(({ path }) => !isAside(path));
  const found =
    candidates.find(({ path }) => names.includes(plain(stemOf(path)))) ??
    (said.length > 0 && !isMany(label)
      ? candidates.find(({ path }) => {
          const words = new Set(wordsIn(stemOf(path)).map(rootOf));
          return said.every((word) => words.has(word));
        })
      : undefined);
  // One that hardly anything uses only happens to have the name.
  if (found && best.score - found.score < MAX_BEHIND) return found.path;
  // Far ahead of every other one, and not only for being long: preview.py is the
  // largest file of workflow_engine/, and no engine.
  const about = new Set(
    [...wordsIn(nameOf(folder)), ...wordsIn(label)].map(rootOf),
  );
  const stem = wordsIn(stemOf(best.path)).map(rootOf);
  const isRelated =
    ENTRY.test(wordsIn(stemOf(best.path)).at(-1) ?? "") ||
    stem.some((word) => about.has(word));
  return isRelated &&
    !isAside(best.path) &&
    !isMany(label) &&
    best.score >= CLEAR &&
    (!second || best.score - second.score >= FAR)
    ? best.path
    : null;
}

/** "API controllers" are many; "Retrieval pipeline" is one. */
function isMany(label: string): boolean {
  return /[^s]s$/i.test(label.trim());
}
