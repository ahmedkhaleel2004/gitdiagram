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
  const knee = Math.log10(RELEVANCE_STAR_KNEE + 1);
  const stars = log <= knee ? log : knee + RELEVANCE_PAST_KNEE * (log - knee);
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
  /** `browseRelevance`, worked out the first time the order is asked for. */
  relevance?: number;
}

function relevanceOf(prepared: PreparedBrowseEntry): number {
  prepared.relevance ??= browseRelevance(
    prepared.entry.stargazerCount,
    prepared.lastSuccessfulAtTimestamp,
  );
  return prepared.relevance;
}

export interface PreparedBrowseIndex<
  T extends BrowseIndexEntry = BrowseIndexEntry,
> {
  preparedEntries: PreparedBrowseEntry<T>[];
  sortedEntries: Map<BrowseSort, PreparedBrowseEntry<T>[]>;
}

export function toRepoKey(entry: Pick<BrowseIndexEntry, "username" | "repo">) {
  return `${entry.username.trim().toLowerCase()}/${entry.repo.trim().toLowerCase()}`;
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
  const preparedEntries = entries.map((entry) => ({
    entry,
    lastSuccessfulAtTimestamp: Date.parse(entry.lastSuccessfulAt),
    repoKey: toRepoKey(entry),
  }));

  return {
    preparedEntries,
    sortedEntries: initialSort
      ? new Map([[initialSort, preparedEntries]])
      : new Map(),
  };
}

function getSortedPreparedEntries<T extends BrowseIndexEntry>(
  index: PreparedBrowseIndex<T>,
  sort: BrowseSort,
): PreparedBrowseEntry<T>[] {
  const cachedEntries = index.sortedEntries.get(sort);
  if (cachedEntries) {
    return cachedEntries;
  }

  const sortedEntries = [...index.preparedEntries].sort((left, right) => {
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

  index.sortedEntries.set(sort, sortedEntries);
  return sortedEntries;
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
  const filteredEntries = getSortedPreparedEntries(index, sort).filter(
    ({ entry, repoKey }) => {
      const matchesQuery = normalizedQuery
        ? repoKey.includes(normalizedQuery)
        : true;
      const matchesStarFilter =
        minStars === 0 ? true : (entry.stargazerCount ?? -1) >= minStars;
      return matchesQuery && matchesStarFilter;
    },
  );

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
          Date.parse(entry.lastSuccessfulAt),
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
