import {
  BROWSE_PAGE_SIZE,
  browseRelevance,
  compareNullableStars,
  normalizeBrowseQuery,
  parseTimestampMs,
  RELEVANCE_ROTATION_POOL,
  rotateRelevance,
  toRepoKey,
  type BrowseIndexEntry,
  type BrowsePageResult,
  type BrowseQuery,
  type BrowseSort,
} from "./catalog";

/** The manifest that names the current generation of the browse index. */
export const BROWSE_MANIFEST_KEY =
  "public/v3/_meta/browse-index-manifest.json.gz";

/**
 * The whole browse index in columns, for the server that answers searches
 * and the orders past the manifest's first pages. As parsed JSON the index
 * (300k entries) took ~100 MB of a 128 MB isolate once prepared; here it is
 * the names in a few long strings, a few typed arrays and every order worked
 * out when the index is written, about a fifth of that.
 *
 * It answers exactly what `getBrowsePageFromPreparedIndex` answers for the
 * same entries: the orders are made with the same comparisons, and an entry
 * that would not come back exactly as it was stored (a timestamp written
 * another way, a name that is not lowercase) is kept whole.
 */
export interface CompactBrowseIndex {
  /** The snapshot generation it was built from. */
  generation: string;
  count: number;
  /**
   * Every `toRepoKey` in the stored (newest first) order, each ended by
   * "\n", in runs of whole names (`NAME_RUN_CHARS` or so each): read in, a
   * run is made into a string on its own, so the names are never in memory
   * twice. An ASCII run may stay the bytes it was stored as
   * (`readCompactBrowseIndex`): a byte is a UTF-16 unit then.
   */
  names: Array<string | Uint8Array>;
  /** The position each run starts at, then `count`. */
  runStarts: Uint32Array;
  /**
   * Where each name starts, counted in UTF-16 units over all the runs as if
   * they were one string; `count + 1` long.
   */
  offsets: Uint32Array;
  /** `parseTimestampMs(lastSuccessfulAt)`. */
  timestamps: Float64Array;
  /** The star count, NaN when unknown (null). */
  stars: Float64Array;
  /** The language's place in `languages` (0: none), plus `RENAMED_FLAG`. */
  flags: Uint16Array;
  /** Language names; the first is a placeholder for "none". */
  languages: string[];
  /** Positions in each order but the stored one (`recent_desc`). */
  orders: Record<StoredOrder, Uint32Array>;
  /** Entries kept as stored because columns would not give them back exactly. */
  exceptions: BrowseExceptions;
}

type BrowseExceptions = Pick<
  ReadonlyMap<number, BrowseIndexEntry>,
  "get" | "size" | typeof Symbol.iterator
>;

const STORED_ORDERS = [
  "recent_asc",
  "stars_desc",
  "stars_asc",
  "name_asc",
  "relevance",
] as const satisfies readonly BrowseSort[];
type StoredOrder = (typeof STORED_ORDERS)[number];

const NAME_RUN_CHARS = 1 << 18;
const RENAMED_FLAG = 0x8000;
const LANGUAGE_MASK = 0x7fff;

function starsOrNull(value: number): number | null {
  return Number.isNaN(value) ? null : value;
}

/**
 * The order of `0..count-1` under `compare`. Sorted as a plain array, by the
 * same sort as `sortPreparedList` from the same starting order, so even a
 * comparison that is not consistent (a timestamp that does not parse) gives
 * the same order.
 */
function sortedPositions(
  count: number,
  compare: (left: number, right: number) => number,
): Uint32Array {
  const positions = Array.from({ length: count }, (_, i) => i);
  return Uint32Array.from(positions.sort(compare));
}

/**
 * Whether `new Date(timestamp).toISOString()` gives the text back. A
 * `YYYY-MM-DDTHH:MM:SS.sssZ` text that parsed (as nearly all do) always
 * does: only other texts are made into one to compare.
 */
function isCanonicalTimestamp(text: string, timestamp: number): boolean {
  if (!Number.isFinite(timestamp)) return false;
  if (CANONICAL_TIMESTAMP.test(text)) {
    // Out of range parts (a 30th of February) do not parse as themselves.
    const year = Number(text.slice(0, 4));
    if (year >= 100) {
      const date = new Date(timestamp);
      return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() + 1 === Number(text.slice(5, 7)) &&
        date.getUTCDate() === Number(text.slice(8, 10)) &&
        date.getUTCHours() === Number(text.slice(11, 13)) &&
        date.getUTCMinutes() === Number(text.slice(14, 16)) &&
        date.getUTCSeconds() === Number(text.slice(17, 19)) &&
        date.getUTCMilliseconds() === Number(text.slice(20, 23))
      );
    }
  }
  try {
    return new Date(timestamp).toISOString() === text;
  } catch {
    return false;
  }
}

const CANONICAL_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** Whether the columns give the entry back exactly as it was stored. */
function roundTrips(
  entry: BrowseIndexEntry,
  key: string,
  timestamp: number,
): boolean {
  const slash = key.indexOf("/");
  if (
    slash < 0 ||
    entry.username !== key.slice(0, slash) ||
    entry.repo !== key.slice(slash + 1) ||
    (entry.stargazerCount !== null &&
      typeof entry.stargazerCount !== "number") ||
    (entry.language !== undefined && typeof entry.language !== "string") ||
    (entry.renamed !== undefined && entry.renamed !== true)
  ) {
    return false;
  }
  if (!isCanonicalTimestamp(entry.lastSuccessfulAt, timestamp)) return false;
  // The same fields in the same order, so it serializes the same.
  let field = 0;
  for (const name in entry) {
    const expected =
      field < 4
        ? FIELD_ORDER[field]
        : field === 4 && entry.language !== undefined
          ? "language"
          : "renamed";
    if (name !== expected) return false;
    field++;
  }
  return (
    field ===
    4 + (entry.language !== undefined ? 1 : 0) + (entry.renamed ? 1 : 0)
  );
}

const FIELD_ORDER = [
  "username",
  "repo",
  "lastSuccessfulAt",
  "stargazerCount",
] as const;

// Name characters by `localeCompare` weight ("_" first, then "-", ".", "/",
// digits, letters). Names made of these alone compare by that weight one
// character at a time, which needs no string per name; the order is still
// checked against `localeCompare` before it is kept.
let nameWeights: Uint8Array | null = null;
function getNameWeights(): Uint8Array {
  if (nameWeights) return nameWeights;
  const weights = new Uint8Array(128);
  Array.from("-./0123456789_abcdefghijklmnopqrstuvwxyz")
    .sort((left, right) => left.localeCompare(right))
    .forEach((character, rank) => {
      weights[character.charCodeAt(0)] = rank + 1;
    });
  nameWeights = weights;
  return weights;
}

/**
 * The positions in `localeCompare` order of their names (what
 * `comparePreparedNamesAscending` sorts by), without a string per name.
 */
function nameOrder(
  count: number,
  names: readonly string[],
  runIndex: Uint16Array,
  runBase: Uint32Array,
  offsets: Uint32Array,
): Uint32Array {
  const weights = getNameWeights();
  const keyAt = (position: number) => {
    const run = runIndex[position]!;
    return names[run]!.slice(
      offsets[position]! - runBase[run]!,
      offsets[position + 1]! - 1 - runBase[run]!,
    );
  };
  const byLocale = (left: number, right: number) =>
    keyAt(left).localeCompare(keyAt(right));
  const byWeight = (left: number, right: number) => {
    const leftText = names[runIndex[left]!]!;
    const rightText = names[runIndex[right]!]!;
    let l = offsets[left]! - runBase[runIndex[left]!]!;
    let r = offsets[right]! - runBase[runIndex[right]!]!;
    const leftEnd = l + offsets[left + 1]! - offsets[left]! - 1;
    const rightEnd = r + offsets[right + 1]! - offsets[right]! - 1;
    for (; ; l++, r++) {
      if (l === leftEnd) return r === rightEnd ? 0 : -1;
      if (r === rightEnd) return 1;
      const leftCode = leftText.charCodeAt(l);
      const rightCode = rightText.charCodeAt(r);
      const leftWeight = leftCode < 128 ? weights[leftCode]! : 0;
      const rightWeight = rightCode < 128 ? weights[rightCode]! : 0;
      // Anything else: as `localeCompare` has it.
      if (!leftWeight || !rightWeight) return byLocale(left, right);
      if (leftWeight !== rightWeight) return leftWeight - rightWeight;
    }
  };
  const order = sortedPositions(count, byWeight);
  for (let k = 1; k < count; k++) {
    if (byLocale(order[k - 1]!, order[k]!) >= 0) {
      return sortedPositions(count, byLocale);
    }
  }
  return order;
}

/**
 * The positions by star count, nulls last, ties by name: one plain numeric
 * sort of (stars, place by name) packed into a number. Null when a count
 * would not pack exactly (the comparison sort answers then).
 */
function starsOrder(
  stars: Float64Array,
  nameRank: Uint32Array,
  byName: Uint32Array,
  direction: "asc" | "desc",
): Uint32Array | null {
  const count = stars.length;
  const scale = 2 ** 21;
  const most = 2 ** 31;
  if (count >= scale) return null;
  const packed = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const value = stars[i]!;
    let place: number;
    if (Number.isNaN(value)) place = most;
    else if (Number.isInteger(value) && value >= 0 && value < most) {
      place = direction === "desc" ? most - 1 - value : value;
    } else return null;
    packed[i] = place * scale + nameRank[i]!;
  }
  packed.sort();
  const order = new Uint32Array(count);
  for (let k = 0; k < count; k++) order[k] = byName[packed[k]! % scale]!;
  return order;
}

/**
 * Builds the columns from the index's entries, in their stored order (the
 * `recent_desc` order). Ties in every order go by name, as they do in
 * `sortPreparedList`, through each entry's place in the name order.
 */
export function buildCompactBrowseIndex(
  entries: readonly BrowseIndexEntry[],
  generation: string,
): CompactBrowseIndex {
  const count = entries.length;
  const offsets = new Uint32Array(count + 1);
  const timestamps = new Float64Array(count);
  const stars = new Float64Array(count);
  const flags = new Uint16Array(count);
  const runIndex = new Uint16Array(count);
  const languages = [""];
  const languageIds = new Map<string, number>();
  const exceptions = new Map<number, BrowseIndexEntry>();
  const names: string[] = [];
  const runStarts: number[] = [];
  // The names are joined a run at a time, so only one run's are ever held
  // as strings of their own.
  let runKeys: string[] = [];
  const closeRun = () => {
    if (runKeys.length) names.push(runKeys.join("\n") + "\n");
    runKeys = [];
  };
  let length = 0;
  for (let i = 0; i < count; i++) {
    const entry = entries[i]!;
    const key = toRepoKey(entry);
    if (i === 0 || length - offsets[runStarts.at(-1)!]! >= NAME_RUN_CHARS) {
      closeRun();
      if (names.length > 0xfffe) throw new Error("Too many browse names.");
      runStarts.push(i);
    }
    runKeys.push(key);
    runIndex[i] = runStarts.length - 1;
    offsets[i] = length;
    length += key.length + 1;
    const timestamp = parseTimestampMs(entry.lastSuccessfulAt);
    timestamps[i] = timestamp;
    stars[i] =
      typeof entry.stargazerCount === "number" ? entry.stargazerCount : NaN;
    let flag = entry.renamed === true ? RENAMED_FLAG : 0;
    if (typeof entry.language === "string") {
      let id = languageIds.get(entry.language);
      if (id === undefined) {
        id = languages.length;
        if (id > LANGUAGE_MASK) throw new Error("Too many browse languages.");
        languages.push(entry.language);
        languageIds.set(entry.language, id);
      }
      flag |= id;
    }
    flags[i] = flag;
    if (!roundTrips(entry, key, timestamp)) exceptions.set(i, entry);
  }
  closeRun();
  offsets[count] = length;
  runStarts.push(count);
  const runBase = Uint32Array.from(runStarts, (start) => offsets[start]!);

  const byName = nameOrder(count, names, runIndex, runBase, offsets);
  const nameRank = new Uint32Array(count);
  for (let i = 0; i < count; i++) nameRank[byName[i]!] = i;
  const tieByName = (left: number, right: number) =>
    nameRank[left]! - nameRank[right]!;
  const byStars = (direction: "asc" | "desc") =>
    starsOrder(stars, nameRank, byName, direction) ??
    sortedPositions(
      count,
      (left, right) =>
        compareNullableStars(
          starsOrNull(stars[left]!),
          starsOrNull(stars[right]!),
          direction,
        ) || tieByName(left, right),
    );
  const relevance = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    relevance[i] = browseRelevance(
      starsOrNull(stars[i]!),
      timestamps[i]!,
      entries[i],
    );
  }

  return {
    generation,
    count,
    names,
    runStarts: Uint32Array.from(runStarts),
    offsets,
    timestamps,
    stars,
    flags,
    languages,
    orders: {
      recent_asc: sortedPositions(
        count,
        (left, right) =>
          timestamps[left]! - timestamps[right]! || tieByName(left, right),
      ),
      stars_desc: byStars("desc"),
      stars_asc: byStars("asc"),
      name_asc: byName,
      relevance: sortedPositions(
        count,
        (left, right) =>
          relevance[right]! - relevance[left]! || tieByName(left, right),
      ),
    },
    exceptions,
  };
}

/** The run of names that holds a position. */
function runOf(index: CompactBrowseIndex, position: number): number {
  const { runStarts } = index;
  let low = 0;
  let high = runStarts.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (runStarts[middle]! <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The `toRepoKey` of the entry at a position. */
function compactKeyAt(index: CompactBrowseIndex, position: number) {
  const run = runOf(index, position);
  const base = index.offsets[index.runStarts[run]!]!;
  const from = index.offsets[position]! - base;
  const to = index.offsets[position + 1]! - 1 - base;
  const text = index.names[run]!;
  return typeof text === "string"
    ? text.slice(from, to)
    : asciiDecoder.decode(text.subarray(from, to));
}

const asciiDecoder = new TextDecoder();

/** `indexOf` in one run of names, for one query: in a string or in bytes. */
function nameFinder(query: string) {
  const length = query.length;
  // Horspool's skips: how far the byte under the query's end lets it move.
  const skips = new Uint32Array(128).fill(length);
  let ascii = true;
  for (let i = 0; i < length; i++) {
    const code = query.charCodeAt(i);
    if (code > 127) ascii = false;
    else if (i < length - 1) skips[code] = length - 1 - i;
  }
  const last = query.charCodeAt(length - 1);
  return (text: string | Uint8Array, from: number): number => {
    if (typeof text === "string") return text.indexOf(query, from);
    if (!ascii) return -1;
    for (let end = from + length - 1; end < text.length;) {
      const code = text[end]!;
      if (code === last) {
        let i = length - 2;
        while (i >= 0 && text[end - length + 1 + i] === query.charCodeAt(i))
          i--;
        if (i < 0) return end - length + 1;
      }
      end += skips[code]!;
    }
    return -1;
  };
}

/** The entry at a stored position, exactly as it was stored. */
function compactEntryAt(
  index: CompactBrowseIndex,
  position: number,
): BrowseIndexEntry {
  const exception = index.exceptions.get(position);
  if (exception) return exception;
  const key = compactKeyAt(index, position);
  const slash = key.indexOf("/");
  const flag = index.flags[position]!;
  const language = flag & LANGUAGE_MASK;
  const entry: BrowseIndexEntry = {
    username: key.slice(0, slash),
    repo: key.slice(slash + 1),
    lastSuccessfulAt: new Date(index.timestamps[position]!).toISOString(),
    stargazerCount: starsOrNull(index.stars[position]!),
  };
  if (language) entry.language = index.languages[language]!;
  if (flag & RENAMED_FLAG) entry.renamed = true;
  return entry;
}

/** Every entry, in the stored order. */
export function compactEntries(index: CompactBrowseIndex): BrowseIndexEntry[] {
  const entries = new Array<BrowseIndexEntry>(index.count);
  for (let i = 0; i < index.count; i++) entries[i] = compactEntryAt(index, i);
  return entries;
}

/** The first `limit` entries of an order. */
export function compactTopEntries(
  index: CompactBrowseIndex,
  sort: StoredOrder,
  limit: number,
): BrowseIndexEntry[] {
  const order = index.orders[sort];
  return Array.from(order.subarray(0, Math.min(limit, order.length)), (i) =>
    compactEntryAt(index, i),
  );
}

function relevanceAt(index: CompactBrowseIndex, position: number): number {
  return browseRelevance(
    starsOrNull(index.stars[position]!),
    index.timestamps[position]!,
    compactEntryAt(index, position),
  );
}

/** The hour's draw of the first `RELEVANCE_ROTATION_POOL` of a list. */
function rotatedPool(
  index: CompactBrowseIndex,
  length: number,
  positionAt: (k: number) => number,
  rotation: number,
): number[] {
  const pool = Math.min(RELEVANCE_ROTATION_POOL, length);
  return rotateRelevance(
    Array.from({ length: pool }, (_, k) => positionAt(k)),
    rotation,
    (position) => relevanceAt(index, position),
    (position) => compactKeyAt(index, position),
  );
}

// The last draw of the whole Relevance order, so pages of the same hour
// reuse it.
const rotatedRelevance = new WeakMap<
  CompactBrowseIndex,
  { rotation: number; pool: number[] }
>();

/** Marks every entry whose name contains `query` (as `includes` would). */
function markNameMatches(
  index: CompactBrowseIndex,
  query: string,
  marks: Uint8Array,
) {
  const { names, offsets, runStarts } = index;
  const find = nameFinder(query);
  let position = 0;
  for (let run = 0; run < names.length; run++) {
    const text = names[run]!;
    const base = offsets[runStarts[run]!]!;
    let from = 0;
    for (;;) {
      const hit = find(text, from);
      if (hit < 0) break;
      const at = base + hit;
      while (offsets[position + 1]! <= at) position++;
      if (at + query.length <= offsets[position + 1]! - 1) {
        marks[position] = 1;
        from = offsets[position + 1]! - base;
      } else {
        // Runs into the next name: not a match of this one.
        from = hit + 1;
      }
    }
  }
}

// Room for one search's matches, kept between searches: a search runs to its
// end without a pause, so no two ever share it, and making it anew left 1.8 MB
// behind each time (tens of MB beside a loading index in a 128 MB isolate).
let searchRoom = { marks: new Uint8Array(0), matches: new Uint32Array(0) };

function roomFor(count: number) {
  if (searchRoom.marks.length !== count) {
    searchRoom = {
      marks: new Uint8Array(count),
      matches: new Uint32Array(count),
    };
  }
  return searchRoom;
}

/** The same page `getBrowsePageFromPreparedIndex` lists for these entries. */
export function getBrowsePageFromCompactIndex(
  index: CompactBrowseIndex,
  query: BrowseQuery,
  pageSize = BROWSE_PAGE_SIZE,
): BrowsePageResult {
  const {
    sort,
    q,
    minStars,
    page: requestedPage,
    rotation,
  } = normalizeBrowseQuery(query);
  const normalizedQuery = q.toLowerCase();
  const order = sort === "recent_desc" ? null : index.orders[sort];

  let total = index.count;
  let positionAt = (k: number) => (order ? order[k]! : k);
  const filtered = normalizedQuery !== "" || minStars > 0;
  if (filtered) {
    const { stars } = index;
    const room = roomFor(index.count);
    const marks = normalizedQuery ? room.marks.fill(0) : null;
    if (marks) markNameMatches(index, normalizedQuery, marks);
    const { matches } = room;
    let count = 0;
    for (let k = 0; k < index.count; k++) {
      const position = order ? order[k]! : k;
      if (marks && !marks[position]) continue;
      // An unknown count (NaN) is never at least `minStars`.
      if (minStars > 0 && !(stars[position]! >= minStars)) continue;
      matches[count++] = position;
    }
    total = count;
    positionAt = (k) => matches[k]!;
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const startIndex = (page - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, total);

  let pool: number[] | null = null;
  if (rotation !== null && startIndex < RELEVANCE_ROTATION_POOL) {
    if (filtered) {
      pool = rotatedPool(index, total, positionAt, rotation);
    } else {
      const kept = rotatedRelevance.get(index);
      pool =
        kept?.rotation === rotation
          ? kept.pool
          : rotatedPool(index, total, positionAt, rotation);
      rotatedRelevance.set(index, { rotation, pool });
    }
  }

  const items: BrowseIndexEntry[] = [];
  for (let k = startIndex; k < endIndex; k++) {
    const position = pool && k < pool.length ? pool[k]! : positionAt(k);
    items.push(compactEntryAt(index, position));
  }
  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
    sort,
    q,
    minStars,
    ...(rotation !== null && { rotation }),
  };
}

// The stored form: "GDBI", a format version and a JSON header's length (u32
// each, little-endian), the header, then each column at an 8-byte boundary
// in `columnLayout` order, then the names in UTF-8. Stored gzipped.
const MAGIC = 0x49424447; // "GDBI"
const FORMAT_VERSION = 1;
const CHUNK_BYTES = 1 << 20;

interface CompactHeader {
  generation: string;
  count: number;
  runStarts: number[];
  /** Each run's length in UTF-8. */
  runBytes: number[];
  languages: string[];
  exceptions: Array<[number, BrowseIndexEntry]>;
}

function assertLittleEndian() {
  if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) {
    throw new Error("The compact browse index needs a little-endian host.");
  }
}

const align8 = (value: number) => Math.ceil(value / 8) * 8;

const EXCEPTIONS_FIELD = ',"exceptions":[';

/**
 * The header's exceptions (its last field, sorted by position) left as the
 * bytes they are stored as; one is made into an entry when it is listed.
 * Parsed, 12,000 of them left 8 MB of garbage behind every index read, which
 * piled up over twenty reads before it was collected.
 */
class StoredExceptions implements BrowseExceptions {
  readonly size: number;
  private readonly positions: Uint32Array;
  private readonly starts: Uint32Array;
  private readonly ends: Uint32Array;

  /** `from`: after the "[" of the list, which is `[position,{…}],…]}`. */
  constructor(
    private readonly json: Uint8Array<ArrayBuffer>,
    from: number,
  ) {
    const found: number[] = [];
    const expect = (at: number, character: string) => {
      if (json[at] !== character.charCodeAt(0))
        throw new Error("Unreadable exceptions in the compact browse index.");
      return at + 1;
    };
    let at = from;
    while (json[at] !== 0x5d /* ] */) {
      at = expect(found.length ? expect(at, ",") : at, "[");
      let position = 0;
      for (; json[at]! >= 0x30 && json[at]! <= 0x39; at++)
        position = position * 10 + json[at]! - 0x30;
      const start = expect(at, ",");
      at = expect(start, "{");
      // An entry holds no other object; a "}" inside a string does not end it.
      for (let inText = false; inText || json[at] !== 0x7d /* } */; at++) {
        if (at >= json.length) expect(at, "}");
        if (json[at] === 0x22 /* " */) inText = !inText;
        else if (inText && json[at] === 0x5c /* \\ */) at++;
      }
      found.push(position, start, ++at);
      at = expect(at, "]");
    }
    this.size = found.length / 3;
    const column = (offset: number) =>
      Uint32Array.from({ length: this.size }, (_, i) => found[i * 3 + offset]!);
    this.positions = column(0);
    this.starts = column(1);
    this.ends = column(2);
  }

  private entryAt(i: number) {
    const json = this.json.subarray(this.starts[i], this.ends[i]);
    return JSON.parse(new TextDecoder().decode(json)) as BrowseIndexEntry;
  }

  get(position: number) {
    let low = 0;
    let high = this.size;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.positions[middle]! < position) low = middle + 1;
      else high = middle;
    }
    return this.positions[low] === position ? this.entryAt(low) : undefined;
  }

  *[Symbol.iterator](): MapIterator<[number, BrowseIndexEntry]> {
    for (let i = 0; i < this.size; i++)
      yield [this.positions[i]!, this.entryAt(i)];
  }

  free() {
    freeBuffer(this.json.buffer);
  }
}

/** The header, its exceptions left as bytes. */
function readHeaderInPlace(json: Uint8Array<ArrayBuffer>) {
  // A quote inside a JSON text is escaped, so this is the field itself.
  const field = new TextEncoder().encode(EXCEPTIONS_FIELD);
  let at = json.indexOf(field[0]!);
  while (at >= 0 && !field.every((byte, i) => json[at + i] === byte))
    at = json.indexOf(field[0]!, at + 1);
  if (at < 0) throw new Error("No exceptions in the compact browse index.");
  const head = new TextDecoder().decode(json.subarray(0, at));
  return {
    header: JSON.parse(`${head}}`) as Omit<CompactHeader, "exceptions">,
    exceptions: new StoredExceptions(json, at + field.length),
  };
}

function freeBuffer(buffer: ArrayBufferLike) {
  (buffer as ArrayBuffer & { transfer(bytes: number): ArrayBuffer }).transfer(
    0,
  );
}

/** Where each column sits in the block after the header. */
function columnLayout(count: number) {
  const columns: Array<[string, number]> = [
    ["timestamps", count * 8],
    ["stars", count * 8],
    ["offsets", (count + 1) * 4],
    ["flags", count * 2],
    ...STORED_ORDERS.map((order): [string, number] => [order, count * 4]),
  ];
  let at = 0;
  const layout = new Map<string, { at: number; bytes: number }>();
  for (const [name, bytes] of columns) {
    layout.set(name, { at, bytes });
    at = align8(at + bytes);
  }
  return { layout, bytes: at };
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

function bytesOf(view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/** The stored form's bytes, a piece at a time (never the whole at once). */
export function* encodeCompactBrowseIndex(
  index: CompactBrowseIndex,
): Generator<Uint8Array<ArrayBuffer>> {
  assertLittleEndian();
  const header = new TextEncoder().encode(
    JSON.stringify({
      generation: index.generation,
      count: index.count,
      runStarts: Array.from(index.runStarts),
      runBytes: index.names.map((run) =>
        typeof run === "string" ? utf8Length(run) : run.byteLength,
      ),
      languages: index.languages,
      exceptions: Array.from(index.exceptions),
    } satisfies CompactHeader),
  );
  const prefix = new Uint8Array(align8(12 + header.byteLength));
  const words = new DataView(prefix.buffer);
  words.setUint32(0, MAGIC, true);
  words.setUint32(4, FORMAT_VERSION, true);
  words.setUint32(8, header.byteLength, true);
  prefix.set(header, 12);
  yield prefix;

  const { layout } = columnLayout(index.count);
  const columns: Record<string, ArrayBufferView> = {
    timestamps: index.timestamps,
    stars: index.stars,
    offsets: index.offsets,
    flags: index.flags,
    ...index.orders,
  };
  for (const [name, { bytes }] of layout) {
    const column = bytesOf(columns[name]!);
    for (let at = 0; at < column.byteLength; at += CHUNK_BYTES) {
      yield column.slice(at, Math.min(at + CHUNK_BYTES, column.byteLength));
    }
    if (align8(bytes) > bytes) yield new Uint8Array(align8(bytes) - bytes);
  }

  const encoder = new TextEncoder();
  for (const run of index.names) {
    yield typeof run === "string" ? encoder.encode(run) : run.slice();
  }
}

/** Gzips the stored form into one buffer. */
export async function gzipCompactBrowseIndex(
  index: CompactBrowseIndex,
): Promise<Uint8Array<ArrayBuffer>> {
  const pieces = encodeCompactBrowseIndex(index);
  const compressed = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const next = pieces.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
  }).pipeThrough(new CompressionStream("gzip"));
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = compressed.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    bytes += value.byteLength;
  }
  const out = new Uint8Array(bytes);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/**
 * A stream's pieces, each good until the next is asked for. On Workers they
 * all arrive in one buffer; left to itself the stream makes a new one for
 * every piece, 25 MB of them for a whole index. Node's gzip stream cannot.
 */
function pieceReader(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
  let byob: ReadableStreamBYOBReader;
  try {
    byob = stream.getReader({ mode: "byob" });
  } catch {
    return stream.getReader();
  }
  let buffer = new ArrayBuffer(CHUNK_BYTES / 4);
  return {
    async read() {
      const piece = await byob.read(new Uint8Array(buffer));
      // Reading moves the buffer into the answer; take it back.
      if (piece.value) buffer = piece.value.buffer;
      return piece;
    },
    releaseLock: () => byob.releaseLock(),
  };
}

/** Reads exactly as many bytes as a target holds from a stream of pieces. */
function streamFiller(reader: ReturnType<typeof pieceReader>) {
  let chunk: Uint8Array = new Uint8Array(0);
  let used = 0;
  return {
    async fill(target: Uint8Array) {
      let filled = 0;
      while (filled < target.byteLength) {
        if (used >= chunk.byteLength) {
          const { done, value } = await reader.read();
          if (done || !value)
            throw new Error("The compact browse index is truncated.");
          chunk = value;
          used = 0;
          continue;
        }
        const take = Math.min(
          target.byteLength - filled,
          chunk.byteLength - used,
        );
        target.set(chunk.subarray(used, used + take), filled);
        filled += take;
        used += take;
      }
    },
    async atEnd() {
      if (used < chunk.byteLength) return false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done || !value) return true;
        if (value.byteLength > 0) return false;
      }
    },
  };
}

/**
 * Reads the stored form from its gzipped bytes as they arrive: the columns
 * go straight into their arrays, so the whole file is never in memory. With
 * `asBytes` the names and exceptions stay bytes beside them, so that
 * `freeCompactBrowseIndex` gives everything back at once.
 */
export async function readCompactBrowseIndex(
  gzipped: ReadableStream<Uint8Array<ArrayBuffer>>,
  { asBytes = false }: { asBytes?: boolean } = {},
): Promise<CompactBrowseIndex> {
  assertLittleEndian();
  const reader = pieceReader(
    gzipped.pipeThrough(new DecompressionStream("gzip")),
  );
  try {
    const input = streamFiller(reader);
    const head = new Uint8Array(12);
    await input.fill(head);
    const words = new DataView(head.buffer);
    if (
      words.getUint32(0, true) !== MAGIC ||
      words.getUint32(4, true) !== FORMAT_VERSION
    ) {
      throw new Error("Not a compact browse index of a known version.");
    }
    const headerBytes = new Uint8Array(
      align8(12 + words.getUint32(8, true)) - 12,
    );
    await input.fill(headerBytes);
    const json = headerBytes.subarray(0, words.getUint32(8, true));
    let header: Omit<CompactHeader, "exceptions">;
    let exceptions: BrowseExceptions;
    if (asBytes) ({ header, exceptions } = readHeaderInPlace(json));
    else {
      const parsed = JSON.parse(
        new TextDecoder().decode(json),
      ) as CompactHeader;
      header = parsed;
      exceptions = new Map(parsed.exceptions);
    }
    const { count } = header;

    const { layout, bytes } = columnLayout(count);
    const nameBytes = header.runBytes.reduce((sum, run) => sum + run, 0);
    const block = new ArrayBuffer(bytes + (asBytes ? nameBytes : 0));
    await input.fill(new Uint8Array(block, 0, bytes));
    const column = (name: string) => layout.get(name)!.at;
    const offsets = new Uint32Array(block, column("offsets"), count + 1);
    const decoder = new TextDecoder();
    const names: CompactBrowseIndex["names"] = [];
    const longestRun = asBytes
      ? null
      : new ArrayBuffer(Math.max(0, ...header.runBytes));
    let at = bytes;
    for (const [i, length] of header.runBytes.entries()) {
      const run = longestRun
        ? new Uint8Array(longestRun, 0, length)
        : new Uint8Array(block, at, length);
      await input.fill(run);
      at += length;
      const units =
        offsets[header.runStarts[i + 1]!]! - offsets[header.runStarts[i]!]!;
      names.push(asBytes && units === length ? run : decoder.decode(run));
    }
    if (!(await input.atEnd())) {
      throw new Error("The compact browse index has trailing bytes.");
    }

    const orders = {} as Record<StoredOrder, Uint32Array>;
    for (const order of STORED_ORDERS) {
      orders[order] = new Uint32Array(block, column(order), count);
    }
    return {
      generation: header.generation,
      count,
      names,
      runStarts: Uint32Array.from(header.runStarts),
      offsets,
      timestamps: new Float64Array(block, column("timestamps"), count),
      stars: new Float64Array(block, column("stars"), count),
      flags: new Uint16Array(block, column("flags"), count),
      languages: header.languages,
      orders,
      exceptions,
    };
  } finally {
    reader.releaseLock();
  }
}

/**
 * Gives back the memory (25 MB) of an index read with `asBytes` that nobody
 * will ask again. Left to the garbage collector, replaced ones stayed until
 * an isolate held more than its 128 MB.
 */
export function freeCompactBrowseIndex(index: CompactBrowseIndex) {
  freeBuffer(index.timestamps.buffer);
  if (index.exceptions instanceof StoredExceptions) index.exceptions.free();
}

/**
 * Walks the whole index, in columns or as entries, a name at a time: what
 * the sitemap needs without making every entry at once.
 */
export interface BrowseIndexListing {
  count: number;
  entryAt(position: number): BrowseIndexEntry;
  nameAt(position: number): { username: string; repo: string };
  /** `Date.parse` of the entry's `lastSuccessfulAt`. */
  timestampAt(position: number): number;
  /** The entries with at least `minimum` stars (unknown counts as -1). */
  entriesWithStars(minimum: number): BrowseIndexEntry[];
}

export function browseIndexListing(
  source: readonly BrowseIndexEntry[] | CompactBrowseIndex,
): BrowseIndexListing {
  if (isCompactBrowseIndex(source)) {
    const index = source;
    return {
      count: index.count,
      entryAt: (position) => compactEntryAt(index, position),
      nameAt: (position) => {
        const exception = index.exceptions.get(position);
        if (exception) return exception;
        const key = compactKeyAt(index, position);
        const slash = key.indexOf("/");
        return { username: key.slice(0, slash), repo: key.slice(slash + 1) };
      },
      timestampAt: (position) => index.timestamps[position]!,
      entriesWithStars: (minimum) => {
        const entries: BrowseIndexEntry[] = [];
        for (let i = 0; i < index.count; i++) {
          const stars = index.stars[i]!;
          if ((Number.isNaN(stars) ? -1 : stars) >= minimum) {
            entries.push(compactEntryAt(index, i));
          }
        }
        return entries;
      },
    };
  }
  const entries = source;
  return {
    count: entries.length,
    entryAt: (position) => entries[position]!,
    nameAt: (position) => entries[position]!,
    timestampAt: (position) =>
      parseTimestampMs(entries[position]!.lastSuccessfulAt),
    entriesWithStars: (minimum) =>
      entries.filter((entry) => (entry.stargazerCount ?? -1) >= minimum),
  };
}

function isCompactBrowseIndex(
  source: readonly BrowseIndexEntry[] | CompactBrowseIndex,
): source is CompactBrowseIndex {
  return !Array.isArray(source);
}
