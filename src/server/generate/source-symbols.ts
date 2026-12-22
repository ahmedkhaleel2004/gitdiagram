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
const USE =
  /(?<![\w$])([A-Za-z_$]\w{2,})(?=[\t ]*(?:\(|::|\.|<|\{|!\(|\/>|>))/g;
// The start of a huge file is enough to name what it uses. Reading all of the
// thirty largest files of a big repository took a quarter of a second here.
const MAX_CHARACTERS = 120_000;
// Languages that use a neighbour's names without importing them.
const IMPORTLESS = /\.(?:go|c|cc|cpp|rb)$/i;

/** "BasicAuth" or "load_config" says something; "url" or "read" does not. */
function isDistinctive(name: string): boolean {
  return /^[A-Z]|[a-z][A-Z]|_/.test(name);
}

function folderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function extensionOf(path: string): string {
  return path.slice(path.lastIndexOf("."));
}

/**
 * For each file, a name it uses from each file it references, where there is one. References of
 * files whose language needs no import (a Go package, C, Ruby) are added to
 * `references` when such a name shows them.
 */
export function findUsedNames(
  files: ReadonlyMap<string, string>,
  references: Record<string, string[]>,
): Map<string, Map<string, string>> {
  const texts = new Map(
    Array.from(files, ([path, text]) => [path, text.slice(0, MAX_CHARACTERS)]),
  );
  const declared = new Map<string, Set<string>>();
  const owners = new Map<string, string[]>();
  for (const [path, text] of texts) {
    const names = new Set<string>();
    for (const pattern of C_SOURCE.test(path) ? [C_FUNCTION] : DECLARATIONS)
      for (const match of text.matchAll(pattern)) names.add(match[1]!);
    declared.set(path, names);
    for (const name of names) {
      const files = owners.get(name);
      if (files) files.push(path);
      else owners.set(name, [path]);
    }
  }
  // Files arrive in the order GitHub answers; the prompt must not depend on it.
  const paths = [...texts.keys()].sort();
  const used = new Map<string, Map<string, string>>();
  for (const [path, text] of texts) {
    const counts = new Map<string, number>();
    for (const match of text.replace(IMPORT_LINE, "").matchAll(USE))
      if (owners.has(match[1]!))
        counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
    const own = declared.get(path)!;
    // The names each other file declares and this one uses, the telling first.
    const byTarget = new Map<string, string[]>();
    for (const name of [...counts.keys()].sort(
      (a, b) =>
        (owners.get(a)?.length ?? 0) - (owners.get(b)?.length ?? 0) ||
        Number(isDistinctive(b)) - Number(isDistinctive(a)) ||
        counts.get(b)! - counts.get(a)! ||
        (a < b ? -1 : 1),
    )) {
      if (own.has(name)) continue;
      for (const target of owners.get(name) ?? []) {
        const names = byTarget.get(target);
        if (names) names.push(name);
        else byTarget.set(target, [name]);
      }
    }
    const from = (target: string) => byTarget.get(target) ?? [];
    const list = (references[path] ??= []);
    if (IMPORTLESS.test(path)) {
      const known = new Set(list);
      for (const target of paths) {
        if (target === path || known.has(target)) continue;
        if (extensionOf(target) !== extensionOf(path)) continue;
        if (/\.go$/i.test(path) && folderOf(target) !== folderOf(path))
          continue;
        if (
          from(target).some(
            (name) =>
              owners.get(name)!.length === 1 &&
              name.length > 4 &&
              // Ruby calls anything by a plain word; only a constant is telling.
              (/\.rb$/i.test(path) ? /^[A-Z]/ : /./).test(name),
          )
        )
          list.push(target);
      }
    }
    const names = new Map<string, string>();
    for (const target of list) {
      const candidates = from(target);
      const name = candidates.find(isDistinctive) ?? candidates[0];
      if (name) names.set(target, name);
    }
    used.set(path, names);
  }
  return used;
}
