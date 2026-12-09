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
 * projects diagrammed lately first (`browseRelevance`). Most stars and Newest
 * are one choice away. A search nobody sorted puts the closest names first
 * and keeps this order within them (`rankByName`, offered as "Best match").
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
 * A listing's place in the Relevance order: stars on a log scale (flattened
 * past `RELEVANCE_STAR_KNEE`), minus the diagram's age at one tenfold of
 * stars per `RELEVANCE_DECADE_MS`. The age is counted from a fixed zero
 * rather than from now, so the order never drifts with the clock and can be
 * worked out once, when the index is written. A missing star count counts as
 * none.
 */
export function browseRelevance(
  stargazerCount: number | null,
  lastSuccessfulAtTimestamp: number,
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
  return stars + time / RELEVANCE_DECADE_MS;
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
}

interface PreparedBrowseEntry<T extends BrowseIndexEntry = BrowseIndexEntry> {
  entry: T;
  lastSuccessfulAtTimestamp: number;
  repoKey: string;
  /** Position in `PreparedBrowseIndex.preparedEntries`. */
  index: number;
  /** `browseRelevance`, worked out the first time the order is asked for. */
  relevance?: number;
}

const RELEVANCE_STAR_KNEE_LOG = Math.log10(RELEVANCE_STAR_KNEE + 1);

/**
 * Fast ISO-8601 UTC timestamp parser for the standard `YYYY-MM-DDTHH:MM:SS(.sss)?Z`
 * shape stored in the browse index, falling back to `Date.parse` for any other format.
 */
function parseTimestampMs(value: string): number {
  const len = value.length;
  if (
    (len === 24 || len === 20) &&
    value.charCodeAt(4) === 45 &&
    value.charCodeAt(7) === 45 &&
    value.charCodeAt(10) === 84 &&
    value.charCodeAt(13) === 58 &&
    value.charCodeAt(16) === 58 &&
    value.charCodeAt(len - 1) === 90
  ) {
    const year =
      (value.charCodeAt(0) - 48) * 1000 +
      (value.charCodeAt(1) - 48) * 100 +
      (value.charCodeAt(2) - 48) * 10 +
      (value.charCodeAt(3) - 48);
    const month =
      (value.charCodeAt(5) - 48) * 10 + (value.charCodeAt(6) - 48) - 1;
    const day = (value.charCodeAt(8) - 48) * 10 + (value.charCodeAt(9) - 48);
    const hour = (value.charCodeAt(11) - 48) * 10 + (value.charCodeAt(12) - 48);
    const minute =
      (value.charCodeAt(14) - 48) * 10 + (value.charCodeAt(15) - 48);
    const second =
      (value.charCodeAt(17) - 48) * 10 + (value.charCodeAt(18) - 48);
    const ms =
      len === 24 && value.charCodeAt(19) === 46
        ? (value.charCodeAt(20) - 48) * 100 +
          (value.charCodeAt(21) - 48) * 10 +
          (value.charCodeAt(22) - 48)
        : 0;
    const time = Date.UTC(year, month, day, hour, minute, second, ms);
    if (Number.isFinite(time)) return time;
  }
  return Date.parse(value);
}

function relevanceOf(prepared: PreparedBrowseEntry): number {
  prepared.relevance ??= browseRelevance(
    prepared.entry.stargazerCount,
    prepared.lastSuccessfulAtTimestamp,
  );
  return prepared.relevance;
}

interface SearchHaystack {
  text: string;
  lineStarts: Int32Array;
}

/**
 * Indexes with more than this many entries use lazy top-K selection for early
 * pages, filter-before-sort for searches/filters, and a packed search string.
 */
const LARGE_INDEX_THRESHOLD = 4_000;
/** How many leading entries top-K caches for unfiltered relevance / stars_desc. */
const TOP_UNFILTERED_CACHE_SIZE = 1_000;

export interface PreparedBrowseIndex<
  T extends BrowseIndexEntry = BrowseIndexEntry,
> {
  preparedEntries: PreparedBrowseEntry<T>[];
  sortedEntries: Map<BrowseSort, PreparedBrowseEntry<T>[]>;
  /** Packed `\n`-delimited lowercase repoKeys for SIMD substring search. */
  haystack?: SearchHaystack;
  /** Precomputed relevance scores, indexed by `PreparedBrowseEntry.index`. */
  relevanceScores?: Float64Array;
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

function compareNullableStars(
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
  const wanted = q
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "");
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

export function normalizeBrowseQuery(
  query: BrowseQuery,
): NormalizedBrowseQuery {
  return {
    sort: parseBrowseSort(query.sort),
    q: (query.q ?? "").trim(),
    minStars: parseMinStars(query.minStars),
    page: parsePageNumber(query.page),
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
      index,
    };
  }

  return {
    preparedEntries,
    sortedEntries: initialSort
      ? new Map([[initialSort, preparedEntries]])
      : new Map(),
  };
}

function getRelevanceScores<T extends BrowseIndexEntry>(
  index: PreparedBrowseIndex<T>,
): Float64Array {
  if (index.relevanceScores) return index.relevanceScores;
  const prepared = index.preparedEntries;
  const scores = new Float64Array(prepared.length);
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i]!;
    scores[i] = browseRelevance(
      item.entry.stargazerCount,
      item.lastSuccessfulAtTimestamp,
    );
  }
  index.relevanceScores = scores;
  return scores;
}

function getSearchHaystack<T extends BrowseIndexEntry>(
  index: PreparedBrowseIndex<T>,
): SearchHaystack {
  if (index.haystack) return index.haystack;
  const prepared = index.preparedEntries;
  const count = prepared.length;
  const keys = new Array<string>(count);
  const lineStarts = new Int32Array(count + 1);
  let offset = 1;
  for (let i = 0; i < count; i++) {
    const key = prepared[i]!.repoKey;
    keys[i] = key;
    lineStarts[i] = offset;
    offset += key.length + 1;
  }
  lineStarts[count] = offset;
  const haystack: SearchHaystack = {
    text: `\n${keys.join("\n")}\n`,
    lineStarts,
  };
  index.haystack = haystack;
  return haystack;
}

function findMatchingPreparedEntries<T extends BrowseIndexEntry>(
  index: PreparedBrowseIndex<T>,
  normalizedQuery: string,
  minStars: number,
): PreparedBrowseEntry<T>[] {
  const { text, lineStarts } = getSearchHaystack(index);
  const prepared = index.preparedEntries;
  const count = prepared.length;
  const matches: PreparedBrowseEntry<T>[] = [];
  let idx = 0;
  let found = text.indexOf(normalizedQuery, 1);
  while (found !== -1) {
    if (lineStarts[idx + 1]! <= found) {
      let step = 1;
      while (idx + step < count && lineStarts[idx + step]! <= found) {
        idx += step;
        step <<= 1;
      }
      let lo = idx;
      let hi = Math.min(idx + step, count);
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (lineStarts[mid]! <= found) lo = mid;
        else hi = mid;
      }
      idx = lo;
    }
    const candidate = prepared[idx]!;
    if (minStars === 0 || (candidate.entry.stargazerCount ?? -1) >= minStars) {
      matches.push(candidate);
    }
    found = text.indexOf(normalizedQuery, lineStarts[idx + 1]!);
  }
  return matches;
}

function sortPreparedList<T extends BrowseIndexEntry>(
  list: PreparedBrowseEntry<T>[],
  sort: BrowseSort,
  relevanceScores?: Float64Array,
): PreparedBrowseEntry<T>[] {
  if (sort === "relevance" && relevanceScores) {
    return list.sort(
      (left, right) =>
        relevanceScores[right.index]! - relevanceScores[left.index]! ||
        comparePreparedNamesAscending(left, right),
    );
  }
  return list.sort((left, right) => {
    let result = 0;

    switch (sort) {
      case "relevance":
        result = relevanceOf(right) - relevanceOf(left);
        break;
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

  const relevanceScores =
    sort === "relevance" ? getRelevanceScores(index) : undefined;
  const sortedEntries = sortPreparedList(
    index.preparedEntries.slice(),
    sort,
    relevanceScores,
  );

  index.sortedEntries.set(sort, sortedEntries);
  return sortedEntries;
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
  const scores =
    sort === "relevance"
      ? getRelevanceScores(index)
      : (() => {
          const arr = new Float64Array(count);
          for (let i = 0; i < count; i++) {
            arr[i] = prepared[i]!.entry.stargazerCount ?? -1;
          }
          return arr;
        })();

  const ascending = scores.slice().sort();
  const cutOff = ascending[Math.max(0, ascending.length - limit)]!;
  const candidates: PreparedBrowseEntry<T>[] = [];
  for (let i = 0; i < count; i++) {
    if (scores[i]! >= cutOff) {
      candidates.push(prepared[i]!);
    }
  }
  const top = sortPreparedList(
    candidates,
    sort,
    sort === "relevance" ? scores : undefined,
  ).slice(0, limit);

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
  } = normalizeBrowseQuery(query);
  const normalizedQuery = q.toLowerCase();
  const totalUnfiltered = index.preparedEntries.length;

  // Unfiltered queries skip `.filter()` entirely; on large indexes, early pages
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
    };
  }

  let filteredEntries: PreparedBrowseEntry<T>[];
  const cachedFull = index.sortedEntries.get(sort);
  if (totalUnfiltered > LARGE_INDEX_THRESHOLD) {
    if (normalizedQuery) {
      // Substring search via packed haystack + SIMD indexOf, then sort only hits.
      const matches = findMatchingPreparedEntries(
        index,
        normalizedQuery,
        minStars,
      );
      if (cachedFull && matches.length > totalUnfiltered / 2) {
        filteredEntries = cachedFull.filter(
          ({ entry, repoKey }) =>
            repoKey.includes(normalizedQuery) &&
            (minStars === 0 || (entry.stargazerCount ?? -1) >= minStars),
        );
      } else {
        filteredEntries = sortPreparedList(
          matches,
          sort,
          sort === "relevance" ? getRelevanceScores(index) : undefined,
        );
      }
    } else if (cachedFull) {
      filteredEntries = [];
      for (let i = 0; i < cachedFull.length; i++) {
        const item = cachedFull[i]!;
        if ((item.entry.stargazerCount ?? -1) >= minStars) {
          filteredEntries.push(item);
        }
      }
    } else {
      // Filter by minStars before sorting so cold filtered queries skip sorting
      // hundreds of thousands of low-star repositories.
      const matches: PreparedBrowseEntry<T>[] = [];
      const prepared = index.preparedEntries;
      for (let i = 0; i < prepared.length; i++) {
        const item = prepared[i]!;
        if ((item.entry.stargazerCount ?? -1) >= minStars) {
          matches.push(item);
        }
      }
      filteredEntries = sortPreparedList(
        matches,
        sort,
        sort === "relevance" ? getRelevanceScores(index) : undefined,
      );
    }
  } else {
    filteredEntries = getSortedPreparedEntries(index, sort).filter(
      ({ entry, repoKey }) => {
        const matchesQuery = normalizedQuery
          ? repoKey.includes(normalizedQuery)
          : true;
        const matchesStarFilter =
          minStars === 0 ? true : (entry.stargazerCount ?? -1) >= minStars;
        return matchesQuery && matchesStarFilter;
      },
    );
  }

  const total = filteredEntries.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const startIndex = (page - 1) * pageSize;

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
  // A typed array sorts numbers ascending without a comparator: the cut-off
  // is the `limit`-th best score.
  const ascending = scores.slice().sort();
  const cutOff = ascending[Math.max(0, ascending.length - limit)]!;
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

  return {
    items: entries.slice(startIndex, endIndex),
    total: index.total,
    page,
    pageSize: BROWSE_PAGE_SIZE,
    totalPages,
    sort: normalized.sort,
    q: normalized.q,
    minStars: normalized.minStars,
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
