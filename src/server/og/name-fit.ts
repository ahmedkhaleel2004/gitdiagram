/*
 * Fitting a repository's name to a share card. A GitHub owner or
 * repository name holds only letters, digits and - _ . so the widths of
 * those characters in the card's fonts (public/og-fonts, read off their
 * advance widths, in thousandths of an em) measure it exactly: no guessing
 * from an average character.
 */

const CHARACTERS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_./ ";

const table = (widths: string) => {
  const values = widths.split(",").map(Number);
  return new Map(
    [...CHARACTERS].map((character, index) => [
      character,
      values[index]! / 1000,
    ]),
  );
};

const FACES = {
  /** Archivo-Display.ttf, registered as weight 700. */
  display: table(
    "623,642,613,642,628,354,642,633,267,265,599,267,956,633,651,642,642,393,587,368,633,576,843,601,576,552,778,772,796,797,737,671,866,814,309,628,773,624,939,814,860,733,860,786,730,689,802,741,1034,766,745,704,640,613,640,642,636,641,643,620,646,642,360,550,308,301,236",
  ),
  /** Archivo-Regular.ttf, weight 400. */
  regular: table(
    "545,567,519,567,548,280,556,563,225,223,514,225,860,563,570,567,567,332,510,297,562,504,723,513,504,498,682,698,728,734,677,612,796,736,267,559,662,536,847,736,788,665,788,727,673,606,731,648,924,680,655,635,573,521,567,573,555,571,573,553,574,573,333,485,277,294,209",
  ),
};

type NameFace = keyof typeof FACES;

/** Anything else (never in a valid name) is measured as a wide letter. */
const UNKNOWN = 0.86;

/** `text`'s width in ems, with `tracking` (ems) after every character. */
export function textEms(text: string, face: NameFace, tracking = 0): number {
  let ems = 0;
  for (const character of text)
    ems += (FACES[face].get(character) ?? UNKNOWN) + tracking;
  return ems;
}

/**
 * Where a long name may break: after a - _ or . and before a capital that
 * follows a small letter (camelCase), so each line stays a readable piece.
 */
export function nameChunks(name: string): string[] {
  return name
    .split(/(?<=[-_.])|(?<=[a-z0-9])(?=[A-Z])/u)
    .filter((chunk) => chunk.length > 0);
}

/** `chunks` filled greedily into lines no wider than `maxEms`, or null. */
function fillLines(
  chunks: string[],
  maxEms: number,
  face: NameFace,
  tracking: number,
): string[] | null {
  const lines: string[] = [];
  let line = "";
  for (const chunk of chunks) {
    const next = line + chunk;
    if (textEms(next, face, tracking) <= maxEms) {
      line = next;
      continue;
    }
    if (!line || textEms(chunk, face, tracking) > maxEms) return null;
    lines.push(line);
    line = chunk;
  }
  if (line) lines.push(line);
  return lines;
}

interface FittedName {
  lines: string[];
  size: number;
}

/**
 * The biggest size (from `max` down to `min`, in whole pixels) at which
 * `name` fits `width` on one line, else on up to `maxLines` lines broken
 * between its pieces (nameChunks). A name too long even then is cut short
 * with an ellipsis at `min`.
 */
export function fitName(
  name: string,
  {
    width,
    max,
    min,
    oneLineMin = min,
    maxLines,
    face,
    tracking = 0,
  }: {
    width: number;
    max: number;
    min: number;
    /** Below this size a name breaks onto more lines instead. */
    oneLineMin?: number;
    maxLines: number;
    face: NameFace;
    tracking?: number;
  },
): FittedName {
  const ems = textEms(name, face, tracking);
  const oneLine = Math.floor(width / ems);
  if (oneLine >= oneLineMin)
    return { lines: [name], size: Math.min(max, oneLine) };
  const chunks = nameChunks(name);
  for (let size = Math.min(max, oneLineMin); size >= min; size -= 1) {
    const lines = fillLines(chunks, width / size, face, tracking);
    if (lines && lines.length <= maxLines) return { lines, size };
  }
  if (maxLines === 1 && oneLine >= min) return { lines: [name], size: oneLine };
  // Still too long: as many lines as allowed at `min`, the last cut short.
  const maxEms = width / min;
  const lines: string[] = [];
  let line = "";
  for (const character of name) {
    if (textEms(line + character, face, tracking) > maxEms) {
      lines.push(line);
      line = "";
    }
    line += character;
  }
  lines.push(line);
  if (lines.length <= maxLines) return { lines, size: min };
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1]!;
  while (last && textEms(`${last}…`, face, tracking) > maxEms)
    last = last.slice(0, -1);
  kept[maxLines - 1] = `${last}…`;
  return { lines: kept, size: min };
}
