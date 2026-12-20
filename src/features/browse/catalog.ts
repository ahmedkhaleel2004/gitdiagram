import { parseGitHubRepoUrl } from "../diagram/github-url";

export const BROWSE_PAGE_SIZE = 20;
const MIN_STAR_FILTER_VALUES = [0, 10, 100, 1000] as const;
const BROWSE_SORTS = [
  "relevance",
  "recent_desc",
  "recent_asc",
  "stars_desc",
  "stars_asc",
  "name_asc",
] as const;

export type BrowseSort = (typeof BROWSE_SORTS)[number];

/**
 * The order a listing takes when nobody picked one: Relevance, well-known
 * projects diagrammed lately first (`browseRelevance`), with its first
 * `RELEVANCE_ROTATION_POOL` drawn again every hour (`rotateRelevance`). Most
 * stars and Newest are one choice away. A search nobody sorted puts the
 * closest names first and keeps this order within them (`rankByName`,
 * offered as "Best match").
 */
export const DEFAULT_BROWSE_SORT: BrowseSort = "relevance";

/**
 * How long it takes for a diagram's age to cost as much as a tenfold
 * difference in stars (below `RELEVANCE_STAR_KNEE`): a repository with ten
 * times the stars ranks level with one diagrammed this much later.
 */
export const RELEVANCE_DECADE_MS = 24 * 60 * 60 * 1000;

/**
 * Past this many stars, more stars barely count (`RELEVANCE_PAST_KNEE` of a
 * tenfold each). The biggest projects are diagrammed again every few hours,
 * so without it they fill the whole first page and a well-known 20k-star
 * repository made a moment ago never shows.
 */
export const RELEVANCE_STAR_KNEE = 10_000;
export const RELEVANCE_PAST_KNEE = 0.15;

/**
 * What a list rather than a project costs (in tenfolds of stars): a
 * repository with no code GitHub can name (no language, or Markdown) or
 * named like a collection (`awesome-*`, roadmaps, interview questions,
 * books, courses, cheat sheets, prompt and skill packs). Their stars run far
 * ahead of what their diagrams show, and they are diagrammed again all day.
 * A collection ranks level with a project with a thirtieth of its stars.
 */
export const RELEVANCE_COLLECTION_PENALTY = 1.5;

// Whole words of the repository's name (split on - _ .), never one
// project's name.
const COLLECTION_NAME =
  /(?:^|[-_.])(?:awesome|roadmaps?|interviews?|cheat-?sheets?|e?books?|resources?|lists?|curated|collections?|tutorials?|courses?|guides?|notes|tips|prompts?|skills|templates?|jobs|internships?|questions|papers|links|bookmarks|handbook|study|learn|learning|100-?days|system-design|build-your-own|public-apis|free)(?:$|[-_.])/i;

/** Whether a repository reads as a list or collection rather than a project. */
export function looksLikeCollection(
  entry: Pick<BrowseIndexEntry, "repo" | "language">,
): boolean {
  return (
    !entry.language ||
    entry.language === "Markdown" ||
    COLLECTION_NAME.test(entry.repo)
  );
}

/**
 * How long one draw of the default order's first pages lasts: an hour, the
 * same hour the sponsor slot turns on (`sponsorRotationSlot`), so a page
 * kept at the edge for one slot shows one draw.
 */
export const RELEVANCE_ROTATION_MS = 60 * 60 * 1000;
/**
 * How many of the Relevance order's first entries each hour's draw shuffles:
 * its first 50 pages, which the index manifest carries
 * (`RELEVANT_BROWSE_INDEX_SIZE`). Past them the order is the plain one, so
 * paging on never repeats or skips a listing.
 */
export const RELEVANCE_ROTATION_POOL = 1_000;
/**
 * How far the draw reaches, in tenfolds of stars: each listing's place moves
 * by a Gumbel draw this wide, so a listing comes first in proportion to
 * `exp(relevance / spread)`. Measured on the real index (288k): the first 20
 * share about 3 listings with the hour before, ~200 different repositories
 * lead some hour of a day, and 19 of every 20 still have 1,000+ stars.
 */
const RELEVANCE_ROTATION_SPREAD = 0.3;
/** How old a draw an address may still ask for (`?rotation=`), in hours. */
const RELEVANCE_ROTATION_KEPT = 48;

/** The hour's draw of the default order at a moment. */
export function relevanceRotation(now = Date.now()): number {
  return Math.floor(now / RELEVANCE_ROTATION_MS);
}

/**
 * A listing's place in the Relevance order: stars on a log scale (flattened
 * past `RELEVANCE_STAR_KNEE`), minus the diagram's age at one tenfold of
 * stars per `RELEVANCE_DECADE_MS`. The age is counted from a fixed zero
 * rather than from now, so the order never drifts with the clock and can be
 * worked out once, when the index is written. A missing star count counts as
 * none. Given the repository, a list or collection ranks lower
 * (`RELEVANCE_COLLECTION_PENALTY`).
 */
export function browseRelevance(
  stargazerCount: number | null,
  lastSuccessfulAtTimestamp: number,
  /** The repository, to tell a list from a project (`looksLikeCollection`). */
  kind?: Pick<BrowseIndexEntry, "repo" | "language">,
): number {
  const log = Math.log10(Math.max(0, stargazerCount ?? 0) + 1);
  const stars =
    log <= RELEVANCE_STAR_KNEE_LOG
      ? log
      : RELEVANCE_STAR_KNEE_LOG +
        RELEVANCE_PAST_KNEE * (log - RELEVANCE_STAR_KNEE_LOG);
  const time = Number.isFinite(lastSuccessfulAtTimestamp)
    ? lastSuccessfulAtTimestamp
    : 0;
  return (
    stars +
    time / RELEVANCE_DECADE_MS -
    (kind && looksLikeCollection(kind) ? RELEVANCE_COLLECTION_PENALTY : 0)
  );
}

/** Short names a shared address may use for an order (`?sort=newest`). */
const BROWSE_SORT_ALIASES: Record<string, BrowseSort> = {
  relevant: "relevance",
  newest: "recent_desc",
  oldest: "recent_asc",
  stars: "stars_desc",
  name: "name_asc",
};

export interface BrowseIndexEntry {
  username: string;
  repo: string;
  lastSuccessfulAt: string;
  stargazerCount: number | null;
  /** GitHub's primary language, when known (left out when it is not). */
  language?: string;
  /** GitHub knows the repository under another name now (an old name). */
  renamed?: true;
}

export interface BrowseQuery {
  q?: string | null;
  sort?: string | null;
  minStars?: string | number | null;
  page?: string | number | null;
  /**
   * The hour's draw of the Relevance order to list (`relevanceRotation`).
   * Without it the order is the plain one; /browse asks for the current
   * hour, and keeps asking for the one it opened on while paging.
   */
  rotation?: string | number | null;
}

export interface BrowsePageResult<
  T extends BrowseIndexEntry = BrowseIndexEntry,
> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  sort: BrowseSort;
  q: string;
  minStars: number;
  /** The hour's draw this page was listed in, when it was drawn. */
  rotation?: number;
}

export interface RecentBrowseIndex {
  /** The newest diagrams, newest first. */
  entries: BrowseIndexEntry[];
  total: number;
  /**
   * The most-starred diagrams (`stars_desc`), so that list's first pages
   * never read the whole index. Missing from a manifest written before it
   * was added.
   */
  starred?: BrowseIndexEntry[];
  /**
   * The first diagrams of the default order (`relevance`), for the same
   * reason. Missing from a manifest written before it was added.
   */
  relevant?: BrowseIndexEntry[];
}

interface NormalizedBrowseQuery {
  page: number;
  sort: BrowseSort;
  q: string;
  minStars: number;
  /**
   * The hour's draw that orders this listing, or null for the plain order:
   * none asked for, another sort, or a search (closest names first).
   */
  rotation: number | null;
}

interface PreparedBrowseEntry<T extends BrowseIndexEntry = BrowseIndexEntry> {
  entry: T;
  lastSuccessfulAtTimestamp: number;
  repoKey: string;
  /** `browseRelevance`, worked out the first time the order is asked for. */
  relevance?: number;
}

const RELEVANCE_STAR_KNEE_LOG = Math.log10(RELEVANCE_STAR_KNEE + 1);

function daysInUtcMonth(year: number, month1To12: number): number {
  switch (month1To12) {
    case 2:
      return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/**
 * Fast ISO-8601 UTC timestamp parser for valid `YYYY-MM-DDTHH:MM:SS(.sss)?Z`
 * values (year >= 100, calendar-valid month/day/time), falling back to
 * `Date.parse` for any other or malformed input so output matches `Date.parse`
 * identically for every string.
 */
export function parseTimestampMs(value: string): number {
  const len = value.length;
  if (
    (len === 24 || len === 20) &&
    value.charCodeAt(4) === 45 &&
    value.charCodeAt(7) === 45 &&
    value.charCodeAt(10) === 84 &&
    value.charCodeAt(13) === 58 &&
    value.charCodeAt(16) === 58 &&
    value.charCodeAt(len - 1) === 90 &&
    (len === 20 || value.charCodeAt(19) === 46)
  ) {
    const y0 = value.charCodeAt(0) - 48;
    const y1 = value.charCodeAt(1) - 48;
    const y2 = value.charCodeAt(2) - 48;
    const y3 = value.charCodeAt(3) - 48;
    const m0 = value.charCodeAt(5) - 48;
    const m1 = value.charCodeAt(6) - 48;
    const d0 = value.charCodeAt(8) - 48;
    const d1 = value.charCodeAt(9) - 48;
    const h0 = value.charCodeAt(11) - 48;
    const h1 = value.charCodeAt(12) - 48;
    const min0 = value.charCodeAt(14) - 48;
    const min1 = value.charCodeAt(15) - 48;
    const s0 = value.charCodeAt(17) - 48;
    const s1 = value.charCodeAt(18) - 48;
    const ms0 = len === 24 ? value.charCodeAt(20) - 48 : 0;
    const ms1 = len === 24 ? value.charCodeAt(21) - 48 : 0;
    const ms2 = len === 24 ? value.charCodeAt(22) - 48 : 0;
    if (
      (y0 |
        y1 |
        y2 |
        y3 |
        m0 |
        m1 |
        d0 |
        d1 |
        h0 |
        h1 |
        min0 |
        min1 |
        s0 |
        s1 |
        ms0 |
        ms1 |
        ms2) >=
        0 &&
      y0 <= 9 &&
      y1 <= 9 &&
      y2 <= 9 &&
      y3 <= 9 &&
      m0 <= 9 &&
      m1 <= 9 &&
      d0 <= 9 &&
      d1 <= 9 &&
      h0 <= 9 &&
      h1 <= 9 &&
      min0 <= 9 &&
      min1 <= 9 &&
      s0 <= 9 &&
      s1 <= 9 &&
      ms0 <= 9 &&
      ms1 <= 9 &&
      ms2 <= 9
    ) {
      const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
      const month = m0 * 10 + m1;
      const day = d0 * 10 + d1;
      const hour = h0 * 10 + h1;
      const minute = min0 * 10 + min1;
      const second = s0 * 10 + s1;
      if (
        year >= 100 &&
        month >= 1 &&
        month <= 12 &&
        day >= 1 &&
        day <= daysInUtcMonth(year, month) &&
        hour <= 23 &&
        minute <= 59 &&
        second <= 59
      ) {
        return Date.UTC(
          year,
          month - 1,
          day,
          hour,
          minute,
          second,
          ms0 * 100 + ms1 * 10 + ms2,
        );
      }
    }
  }
  return Date.parse(value);
}

function relevanceOf(prepared: PreparedBrowseEntry): number {
  prepared.relevance ??= browseRelevance(
    prepared.entry.stargazerCount,
    prepared.lastSuccessfulAtTimestamp,
    prepared.entry,
  );
  return prepared.relevance;
}

/** FNV-1a over the name, mixed with the hour (murmur3's finalizer): 0..1. */
function hashUnit(text: string, seed: number): number {
  let hash = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return ((hash >>> 0) + 0.5) / 4294967296;
}

/**
 * A listing's Gumbel draw for one round (an hour of the Relevance order, a
 * turn of the reels): the same for every reader of that round, a fresh one
 * the next. Added to scores, scaled by a spread, and sorted, it puts a
 * listing first in proportion to `exp(score / spread)`.
 */
export function roundDraw(key: string, round: number): number {
  return -Math.log(-Math.log(hashUnit(key, round)));
}

/**
 * The hour's draw of a list already in the plain Relevance order: its first
 * `RELEVANCE_ROTATION_POOL` entries, each moved by a Gumbel draw seeded by
 * its name and the hour (the same for every reader of that hour), sorted
 * again; the rest stay where they are. Over the hours the first places go to
 * listings in proportion to `exp(relevance / RELEVANCE_ROTATION_SPREAD)`:
 * the best known and freshest most often, never the same few every time.
 */
export function rotateRelevance<T>(
  ordered: readonly T[],
  rotation: number,
  relevance: (item: T) => number,
  repoKey: (item: T) => string,
): T[] {
  const pool = Math.min(RELEVANCE_ROTATION_POOL, ordered.length);
  const drawn = new Array<{ item: T; score: number; key: string }>(pool);
  for (let i = 0; i < pool; i++) {
    const item = ordered[i]!;
    const key = repoKey(item);
    drawn[i] = {
      item,
      key,
      score:
        relevance(item) + RELEVANCE_ROTATION_SPREAD * roundDraw(key, rotation),
    };
  }
  drawn.sort(
    (left, right) =>
      right.score - left.score || left.key.localeCompare(right.key),
  );
  const rotated = drawn.map(({ item }) => item);
  for (let i = pool; i < ordered.length; i++) rotated.push(ordered[i]!);
  return rotated;
}

// The last draw of each list, so a page of the same hour reuses it.
const rotatedLists = new WeakMap<
  readonly unknown[],
  { rotation: number; rotated: unknown[] }
>();

function rotatedOnce<T>(
  ordered: readonly T[],
  rotation: number,
  relevance: (item: T) => number,
  repoKey: (item: T) => string,
): T[] {
  const kept = rotatedLists.get(ordered);
  if (kept?.rotation === rotation) return kept.rotated as T[];
  const rotated = rotateRelevance(ordered, rotation, relevance, repoKey);
  rotatedLists.set(ordered, { rotation, rotated });
  return rotated;
}

function rotatePrepared<T extends BrowseIndexEntry>(
  ordered: readonly PreparedBrowseEntry<T>[],
  rotation: number,
): PreparedBrowseEntry<T>[] {
  return rotatedOnce(ordered, rotation, relevanceOf, (item) => item.repoKey);
}

/**
 * Indexes with more than this many entries use lazy top-K selection for early
 * unfiltered pages and filter-before-sort when a sort is not cached yet.
 */
const LARGE_INDEX_THRESHOLD = 4_000;
/** How many leading entries top-K caches for unfiltered relevance / stars_desc. */
const TOP_UNFILTERED_CACHE_SIZE = 1_000;

export interface PreparedBrowseIndex<
  T extends BrowseIndexEntry = BrowseIndexEntry,
> {
  preparedEntries: PreparedBrowseEntry<T>[];
  sortedEntries: Map<BrowseSort, PreparedBrowseEntry<T>[]>;
  /** Leading entries for unfiltered early pages when a full sort is not cached. */
  topEntries?: Map<BrowseSort, PreparedBrowseEntry<T>[]>;
}

const UPPER_OR_EDGE_SPACE = /[A-Z]|^\s|\s$/;

export function toRepoKey(entry: Pick<BrowseIndexEntry, "username" | "repo">) {
  const username = UPPER_OR_EDGE_SPACE.test(entry.username)
    ? entry.username.trim().toLowerCase()
    : entry.username;
  const repo = UPPER_OR_EDGE_SPACE.test(entry.repo)
    ? entry.repo.trim().toLowerCase()
    : entry.repo;
  return `${username}/${repo}`;
}

function comparePreparedNamesAscending(
  left: PreparedBrowseEntry,
  right: PreparedBrowseEntry,
) {
  return left.repoKey.localeCompare(right.repoKey);
}

export function compareNullableStars(
  left: number | null,
  right: number | null,
  direction: "asc" | "desc",
) {
  if (left === null && right === null) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  if (right === null) {
    return -1;
  }
  return direction === "asc" ? left - right : right - left;
}

/** Whether a sort is one the catalog knows (so a visitor picked it). */
function isBrowseSort(sort: unknown): sort is BrowseSort {
  return BROWSE_SORTS.includes(sort as BrowseSort);
}

/**
 * The order an address asks for, by its stored name or a short one
 * (`newest`), or null when it names none (the default applies).
 */
export function pickedBrowseSort(sort: unknown): BrowseSort | null {
  if (isBrowseSort(sort)) return sort;
  return typeof sort === "string"
    ? (BROWSE_SORT_ALIASES[sort.trim().toLowerCase()] ?? null)
    : null;
}

// Match SSH remotes against owner/repo, keeping the original query for the
// search field and the link offered when there is no diagram.
export function browseSearchKey(q: string): string {
  const remote = /^(?:ssh:\/\/)?git@/i.test(q) ? parseGitHubRepoUrl(q) : null;
  return remote ? toRepoKey(remote) : q.toLowerCase();
}

/**
 * A page of search results with the closest names first: the repository or
 * owner/repo the visitor typed exactly, then names that start with it, then
 * the rest. Each group keeps the order it came in.
 */
export function rankByName<T>(
  items: T[],
  q: string,
  nameOf: (item: T) => { username: string; repo: string },
): T[] {
  const wanted = browseSearchKey(q.trim()).replace(/^\/+|\/+$/g, "");
  if (!wanted) return items;
  const tier = (entry: T) => {
    const name = nameOf(entry);
    const repo = name.repo.trim().toLowerCase();
    const key = toRepoKey(name);
    if (key === wanted || repo === wanted) return 0;
    if (key.startsWith(wanted) || repo.startsWith(wanted)) return 1;
    return 2;
  };
  return items
    .map((entry, index) => ({ entry, index, tier: tier(entry) }))
    .sort((left, right) => left.tier - right.tier || left.index - right.index)
    .map(({ entry }) => entry);
}

function parseBrowseSort(sort: string | null | undefined): BrowseSort {
  return pickedBrowseSort(sort) ?? DEFAULT_BROWSE_SORT;
}

function parseMinStars(minStars: string | number | null | undefined): number {
  const numericValue =
    typeof minStars === "number"
      ? minStars
      : Number.parseInt(minStars ?? "0", 10);

  return MIN_STAR_FILTER_VALUES.includes(
    numericValue as (typeof MIN_STAR_FILTER_VALUES)[number],
  )
    ? numericValue
    : 0;
}

function parsePageNumber(page: string | number | null | undefined): number {
  const numericPage =
    typeof page === "number" ? page : Number.parseInt(page ?? "1", 10);

  if (!Number.isFinite(numericPage) || numericPage < 1) {
    return 1;
  }

  return Math.floor(numericPage);
}

/**
 * The draw an address asks for: a whole hour no older than
 * `RELEVANCE_ROTATION_KEPT` and not ahead of the next one, else the current
 * hour's. Null when it asks for none.
 */
function parseRotation(
  rotation: string | number | null | undefined,
  now: number,
): number | null {
  if (rotation === null || rotation === undefined || rotation === "") {
    return null;
  }
  const value =
    typeof rotation === "number" ? rotation : Number(rotation.trim());
  const current = relevanceRotation(now);
  return Number.isInteger(value) &&
    value >= current - RELEVANCE_ROTATION_KEPT &&
    value <= current + 1
    ? value
    : current;
}

export function normalizeBrowseQuery(
  query: BrowseQuery,
  now = Date.now(),
): NormalizedBrowseQuery {
  const sort = parseBrowseSort(query.sort);
  const q = (query.q ?? "").trim();
  return {
    sort,
    q,
    minStars: parseMinStars(query.minStars),
    page: parsePageNumber(query.page),
    rotation:
      sort === "relevance" && !q ? parseRotation(query.rotation, now) : null,
  };
}

export function prepareBrowseIndex<T extends BrowseIndexEntry>(
  entries: T[],
  initialSort?: BrowseSort,
): PreparedBrowseIndex<T> {
  const count = entries.length;
  const preparedEntries = new Array<PreparedBrowseEntry<T>>(count);
  for (let index = 0; index < count; index++) {
    const entry = entries[index]!;
    preparedEntries[index] = {
      entry,
      lastSuccessfulAtTimestamp: parseTimestampMs(entry.lastSuccessfulAt),
      repoKey: toRepoKey(entry),
    };
  }

  return {
    preparedEntries,
    sortedEntries: initialSort
      ? new Map([[initialSort, preparedEntries]])
      : new Map(),
  };
}

function filterPreparedList<T extends BrowseIndexEntry>(
  source: readonly PreparedBrowseEntry<T>[],
  normalizedQuery: string,
  minStars: number,
): PreparedBrowseEntry<T>[] {
  const matches: PreparedBrowseEntry<T>[] = [];
  if (normalizedQuery && minStars > 0) {
    for (let i = 0; i < source.length; i++) {
      const item = source[i]!;
      if (
        (item.entry.stargazerCount ?? -1) >= minStars &&
        item.repoKey.includes(normalizedQuery)
      ) {
        matches.push(item);
      }
    }
  } else if (normalizedQuery) {
    for (let i = 0; i < source.length; i++) {
      const item = source[i]!;
      if (item.repoKey.includes(normalizedQuery)) {
        matches.push(item);
      }
    }
  } else {
    for (let i = 0; i < source.length; i++) {
      const item = source[i]!;
      if ((item.entry.stargazerCount ?? -1) >= minStars) {
        matches.push(item);
      }
    }
  }
  return matches;
}

function sortPreparedList<T extends BrowseIndexEntry>(
  list: PreparedBrowseEntry<T>[],
  sort: BrowseSort,
): PreparedBrowseEntry<T>[] {
  if (sort === "relevance") {
    for (let i = 0; i < list.length; i++) {
      relevanceOf(list[i]!);
    }
    return list.sort(
      (left, right) =>
        right.relevance! - left.relevance! ||
        comparePreparedNamesAscending(left, right),
    );
  }
  return list.sort((left, right) => {
    let result = 0;

    switch (sort) {
      case "recent_asc":
        result =
          left.lastSuccessfulAtTimestamp - right.lastSuccessfulAtTimestamp;
        break;
      case "stars_desc":
        result = compareNullableStars(
          left.entry.stargazerCount,
          right.entry.stargazerCount,
          "desc",
        );
        break;
      case "stars_asc":
        result = compareNullableStars(
          left.entry.stargazerCount,
          right.entry.stargazerCount,
          "asc",
        );
        break;
      case "name_asc":
        return comparePreparedNamesAscending(left, right);
      case "recent_desc":
      default:
        result =
          right.lastSuccessfulAtTimestamp - left.lastSuccessfulAtTimestamp;
        break;
    }

    return result || comparePreparedNamesAscending(left, right);
  });
}

function getSortedPreparedEntries<T extends BrowseIndexEntry>(
  index: PreparedBrowseIndex<T>,
  sort: BrowseSort,
): PreparedBrowseEntry<T>[] {
  const cachedEntries = index.sortedEntries.get(sort);
  if (cachedEntries) {
    return cachedEntries;
  }

  const sortedEntries = sortPreparedList(index.preparedEntries.slice(), sort);
  index.sortedEntries.set(sort, sortedEntries);
  return sortedEntries;
}

/**
 * The lowest score that can still be among the best `limit`. A typed array
 * sorts numbers ascending without a comparator, so the `limit`-th best is
 * one index away. Relevance scores come in before the collection penalty
 * (testing every name for a list cost more than the rest of the work): a
 * listing that ranks in once lists pay it scores at least the `limit`-th
 * best less the penalty, so that is the cut-off, and the candidates are then
 * sorted by their full relevance.
 */
function topCutOff(
  scores: Float64Array,
  sort: "relevance" | "stars_desc",
  limit: number,
): number {
  const ascending = scores.slice().sort();
  const best = ascending[Math.max(0, ascending.length - limit)]!;
  return sort === "relevance" ? best - RELEVANCE_COLLECTION_PENALTY : best;
}

function getTopPreparedEntries<T extends BrowseIndexEntry>(
  index: PreparedBrowseIndex<T>,
  sort: "relevance" | "stars_desc",
  limit: number,
): PreparedBrowseEntry<T>[] {
  const cached = index.topEntries?.get(sort);
  if (cached && cached.length >= limit) {
    return cached;
  }

  const prepared = index.preparedEntries;
  const count = prepared.length;
  // Temporary Float64Array (not retained on the index) keeps isolate memory low.
  const scores = new Float64Array(count);
  if (sort === "relevance") {
    // Before the collection penalty: `topCutOff` leaves room for it.
    for (let i = 0; i < count; i++) {
      const item = prepared[i]!;
      scores[i] = browseRelevance(
        item.entry.stargazerCount,
        item.lastSuccessfulAtTimestamp,
      );
    }
  } else {
    for (let i = 0; i < count; i++) {
      scores[i] = prepared[i]!.entry.stargazerCount ?? -1;
    }
  }

  const cutOff = topCutOff(scores, sort, limit);
  const candidates: PreparedBrowseEntry<T>[] = [];
  for (let i = 0; i < count; i++) {
    if (scores[i]! >= cutOff) {
      candidates.push(prepared[i]!);
    }
  }
  const top = sortPreparedList(candidates, sort).slice(0, limit);

  index.topEntries ??= new Map();
  index.topEntries.set(sort, top);
  return top;
}

export function getBrowsePageFromPreparedIndex<T extends BrowseIndexEntry>(
  index: PreparedBrowseIndex<T>,
  query: BrowseQuery,
  pageSize = BROWSE_PAGE_SIZE,
): BrowsePageResult<T> {
  const {
    sort,
    q,
    minStars,
    page: requestedPage,
    rotation,
  } = normalizeBrowseQuery(query);
  const normalizedQuery = browseSearchKey(q);
  const totalUnfiltered = index.preparedEntries.length;

  // Unfiltered queries skip filtering entirely; on large indexes, early pages
  // of relevance / stars_desc also avoid sorting all 280k entries via top-K.
  if (!normalizedQuery && minStars === 0) {
    const totalPages = Math.max(1, Math.ceil(totalUnfiltered / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const startIndex = (page - 1) * pageSize;
    const endIndex = Math.min(startIndex + pageSize, totalUnfiltered);

    const cachedFull = index.sortedEntries.get(sort);
    let sliceSource: PreparedBrowseEntry<T>[];
    if (cachedFull) {
      sliceSource = cachedFull;
    } else if (
      totalUnfiltered > LARGE_INDEX_THRESHOLD &&
      (sort === "relevance" || sort === "stars_desc") &&
      endIndex <= TOP_UNFILTERED_CACHE_SIZE
    ) {
      sliceSource = getTopPreparedEntries(
        index,
        sort,
        Math.min(TOP_UNFILTERED_CACHE_SIZE, totalUnfiltered),
      );
    } else {
      sliceSource = getSortedPreparedEntries(index, sort);
    }
    if (rotation !== null && startIndex < RELEVANCE_ROTATION_POOL) {
      sliceSource = rotatePrepared(sliceSource, rotation);
    }

    return {
      items: sliceSource
        .slice(startIndex, startIndex + pageSize)
        .map(({ entry }) => entry),
      total: totalUnfiltered,
      page,
      pageSize,
      totalPages,
      sort,
      q,
      minStars,
      ...(rotation !== null && { rotation }),
    };
  }

  let filteredEntries: PreparedBrowseEntry<T>[];
  const cachedFull = index.sortedEntries.get(sort);
  if (cachedFull) {
    // Preserve the exact supplied/cached order (including newest-first ties)
    // without ever re-sorting or allocating extra search structures.
    filteredEntries = filterPreparedList(cachedFull, normalizedQuery, minStars);
  } else if (totalUnfiltered > LARGE_INDEX_THRESHOLD) {
    // Sort not yet materialized: filter first so only matching entries are
    // sorted (and no extra 280k sorted array is retained in the isolate).
    const matches = filterPreparedList(
      index.preparedEntries,
      normalizedQuery,
      minStars,
    );
    filteredEntries = sortPreparedList(matches, sort);
  } else {
    filteredEntries = filterPreparedList(
      getSortedPreparedEntries(index, sort),
      normalizedQuery,
      minStars,
    );
  }

  const total = filteredEntries.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const startIndex = (page - 1) * pageSize;
  if (rotation !== null && startIndex < RELEVANCE_ROTATION_POOL) {
    filteredEntries = rotateRelevance(
      filteredEntries,
      rotation,
      relevanceOf,
      (item) => item.repoKey,
    );
  }

  return {
    items: filteredEntries
      .slice(startIndex, startIndex + pageSize)
      .map(({ entry }) => entry),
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

export function getBrowsePageFromEntries<T extends BrowseIndexEntry>(
  entries: T[],
  query: BrowseQuery,
  pageSize = BROWSE_PAGE_SIZE,
): BrowsePageResult<T> {
  return getBrowsePageFromPreparedIndex(
    prepareBrowseIndex(entries),
    query,
    pageSize,
  );
}

/**
 * The first `limit` entries of an order (`stars_desc` or `relevance`, ties by
 * name), without sorting the whole index: only the entries that score at
 * least as well as the cut-off are fully sorted.
 */
function topBrowseEntries<T extends BrowseIndexEntry>(
  entries: T[],
  sort: "stars_desc" | "relevance",
  limit: number,
): T[] {
  if (limit <= 0 || entries.length === 0) return [];
  const scores = Float64Array.from(entries, (entry) =>
    sort === "relevance"
      ? browseRelevance(
          entry.stargazerCount,
          parseTimestampMs(entry.lastSuccessfulAt),
        )
      : (entry.stargazerCount ?? -1),
  );
  const cutOff = topCutOff(scores, sort, limit);
  const candidates = prepareBrowseIndex(
    entries.filter((_, index) => scores[index]! >= cutOff),
  ).preparedEntries;
  return getSortedPreparedEntries(
    { preparedEntries: candidates, sortedEntries: new Map() },
    sort,
  )
    .slice(0, limit)
    .map(({ entry }) => entry);
}

/** The `limit` most-starred entries in the `stars_desc` order. */
export function mostStarredBrowseEntries<T extends BrowseIndexEntry>(
  entries: T[],
  limit: number,
): T[] {
  return topBrowseEntries(entries, "stars_desc", limit);
}

/** The first `limit` entries of the default order (`relevance`). */
export function mostRelevantBrowseEntries<T extends BrowseIndexEntry>(
  entries: T[],
  limit: number,
): T[] {
  return topBrowseEntries(entries, "relevance", limit);
}

export function getBrowsePageFromRecentIndex(
  index: RecentBrowseIndex,
  query: BrowseQuery,
): BrowsePageResult | null {
  const normalized = normalizeBrowseQuery(query);
  const entries =
    normalized.sort === "recent_desc"
      ? index.entries
      : normalized.sort === "stars_desc"
        ? index.starred
        : normalized.sort === "relevance"
          ? index.relevant
          : undefined;
  if (normalized.q || normalized.minStars !== 0 || !entries) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(index.total / BROWSE_PAGE_SIZE));
  const page = Math.min(normalized.page, totalPages);
  const startIndex = (page - 1) * BROWSE_PAGE_SIZE;
  const endIndex = Math.min(startIndex + BROWSE_PAGE_SIZE, index.total);
  if (endIndex > entries.length) {
    return null;
  }
  const { rotation } = normalized;
  const drawn = rotation !== null && startIndex < RELEVANCE_ROTATION_POOL;
  // The hour's draw shuffles the whole pool: without all of it here, the
  // full index answers (so these pages and the ones after never overlap).
  if (
    drawn &&
    entries.length < Math.min(RELEVANCE_ROTATION_POOL, index.total)
  ) {
    return null;
  }
  const listed = drawn
    ? rotatedOnce(
        entries,
        rotation,
        (entry) =>
          browseRelevance(
            entry.stargazerCount,
            parseTimestampMs(entry.lastSuccessfulAt),
            entry,
          ),
        toRepoKey,
      )
    : entries;

  return {
    items: listed.slice(startIndex, endIndex),
    total: index.total,
    page,
    pageSize: BROWSE_PAGE_SIZE,
    totalPages,
    sort: normalized.sort,
    q: normalized.q,
    minStars: normalized.minStars,
    ...(rotation !== null && { rotation }),
  };
}

export function buildBrowseSearchParams(
  query: Pick<BrowsePageResult, "q" | "sort" | "minStars"> & {
    page?: number;
  },
): URLSearchParams {
  const params = new URLSearchParams();

  if (query.q) {
    params.set("q", query.q);
  }
  if (query.sort !== DEFAULT_BROWSE_SORT) {
    params.set("sort", query.sort);
  }
  if (query.minStars > 0) {
    params.set("minStars", String(query.minStars));
  }
  if ((query.page ?? 1) > 1) {
    params.set("page", String(query.page));
  }

  return params;
}

export function buildBrowseHref(
  query: Pick<BrowsePageResult, "q" | "sort" | "minStars"> & {
    page?: number;
  },
  pathname = "/browse",
) {
  const queryString = buildBrowseSearchParams(query).toString();
  return queryString ? `${pathname}?${queryString}` : pathname;
}
