// What of a repository is not worth a place on its map: files a machine wrote,
// tables, and trees that are there twice.

const FILLER_NAME =
  /(?:\.gen|[._-]generated|\.pb|_pb2|_pb2_grpc|\.g|\.freezed|\.designer|\.tmLanguage|[a-z]Weights)\.[a-z]+$|(?<!code)_gen\.(?:go|ts|js|cs)$|_sh_masks?\.h$|[_-]tables?\.(?:c|h|cc|cpp)$|^generated\./i;
// Said in a comment at the top: not @GeneratedValue, nor a "generated" column.
const WRITTEN_BY_MACHINE =
  /^[\t ]*(?:\/\/|\/?\*|#|<!--|--|;|""")[^\n]{0,120}?(?:@generated\b|DO NOT EDIT|auto-?generated\b(?! (?:by default|field|column))|(?:file|code|bindings) (?:(?:is|was|were) )?generated)/im;
// What code does. A register map, a lookup table or a word list does none of it.
const DOING =
  /\b(?:if|for|while|return|switch|case|match|fn|func|function|def|class|impl|struct|template|await|yield|end|render|routes?)\b|=>|<\w+[ />]|\)\s*\{/g;
const MIN_TABLE_CHARACTERS = 20_000;
const SAMPLE = 40_000;
const MIN_DOING_PER_KB = 0.4;
// A header this long that was not read holds definitions, not behavior.
const LONG_HEADER_BYTES = 120_000;

/** Whether a file was generated or only holds data. */
export function isFiller(path: string, size: number, text?: string): boolean {
  if (path.includes("/asic_reg/")) return true;
  if (FILLER_NAME.test(path.slice(path.lastIndexOf("/") + 1))) return true;
  if (text === undefined)
    return /\.(?:h|hpp)$/i.test(path) && size > LONG_HEADER_BYTES;
  if (WRITTEN_BY_MACHINE.test(text.slice(0, 600))) return true;
  if (text.length < MIN_TABLE_CHARACTERS) return false;
  // From the middle: a table often comes with a little code around it.
  const from = Math.max(0, Math.floor((text.length - SAMPLE) / 2));
  const sample = text.slice(from, from + SAMPLE);
  const doing = sample.match(DOING)?.length ?? 0;
  return doing < (MIN_DOING_PER_KB * sample.length) / 1_000;
}

const MAX_COPY_DEPTH = 4;
const MIN_SHARED_FILES = 12;
const SHARED_PART = 0.5;
// More places than this for one name below a folder: everyone has it (src/index.ts).
const MAX_HOMES = 5;
const OLD =
  /(?:^|[/_.-])(?:legacy|old|deprecated|backup|bak|copy|archived?|previous|v\d+)(?:$|[/_.-])/i;

/**
 * Folders that largely repeat another one, by the names below them: legacy/src
 * beside src. The one that is called old, or that is smaller, is the copy.
 */
export function copiedFolders(
  paths: readonly string[],
  size: (path: string) => number,
): string[] {
  const homes = new Map<string, string[]>();
  const count = new Map<string, number>();
  const bytes = new Map<string, number>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let cut = 1; cut <= MAX_COPY_DEPTH && cut < parts.length; cut++) {
      const folder = parts.slice(0, cut).join("/");
      count.set(folder, (count.get(folder) ?? 0) + 1);
      bytes.set(folder, (bytes.get(folder) ?? 0) + size(path));
      // Two names at least: one alone is anyone's.
      if (parts.length - cut < 2) continue;
      const below = parts.slice(cut).join("/");
      const list = homes.get(below);
      if (list) list.push(folder);
      else homes.set(below, [folder]);
    }
  }
  const shared = new Map<string, number>();
  for (const list of homes.values()) {
    if (list.length < 2 || list.length > MAX_HOMES) continue;
    for (const a of list)
      for (const b of list)
        if (a < b && !b.startsWith(`${a}/`)) {
          const pair = `${a}\n${b}`;
          shared.set(pair, (shared.get(pair) ?? 0) + 1);
        }
  }
  const copies = new Set<string>();
  for (const [pair, together] of shared) {
    if (together < MIN_SHARED_FILES) continue;
    const [a = "", b = ""] = pair.split("\n");
    const isOld = [a, b].map((folder) => OLD.test(folder));
    const smaller =
      isOld[0] !== isOld[1]
        ? isOld[0]
          ? a
          : b
        : bytes.get(a)! < bytes.get(b)!
          ? a
          : b;
    if (together >= SHARED_PART * count.get(smaller)!) copies.add(smaller);
  }
  // A copy inside a copy says nothing more.
  return [...copies]
    .filter(
      (folder) => ![...copies].some((other) => folder.startsWith(`${other}/`)),
    )
    .sort();
}

// Work on a path grows with its length and depth, and GitHub limits neither. Of
// 18 large repositories none has one over 221 characters or 18 folders deep.
const MAX_PATH_CHARACTERS = 1_000;
const MAX_PATH_DEPTH = 50;

/** How much of a repository the limits left out. Counts only: names stay here. */
export interface LeftOut {
  longPaths: number;
  deepPaths: number;
}

/** Whether a path is within the limits; one that is not is counted. */
export function isWithinLimits(path: string, leftOut: LeftOut): boolean {
  if (path.length > MAX_PATH_CHARACTERS) {
    leftOut.longPaths++;
    return false;
  }
  let depth = 1;
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1))
    if (++depth > MAX_PATH_DEPTH) {
      leftOut.deepPaths++;
      return false;
    }
  return true;
}

/** One line for a run in which a limit was reached. */
export function logLeftOut(leftOut: LeftOut | undefined, names = 0): void {
  const { longPaths = 0, deepPaths = 0 } = leftOut ?? {};
  if (longPaths || deepPaths || names)
    console.info(
      JSON.stringify({
        event: "generate.reading_limits",
        long_paths: longPaths,
        deep_paths: deepPaths,
        names,
      }),
    );
}
