import type { BrowseIndexEntry } from "./catalog";

// GitHub keeps a renamed repository answering under its old name too, so a
// list can hold the same project twice (tiangolo/fastapi and
// fastapi/fastapi). Lists show it once, under its current name, with the old
// one as a "formerly" line.

export interface RepoNameParts {
  username: string;
  repo: string;
}

export interface FoldedItem<T> {
  item: T;
  /** The old name folded into this listing. */
  formerly?: RepoNameParts;
  /** An old name whose current name is not in this list. */
  oldName?: boolean;
}

/**
 * One listing per repository: of two listings for the same project, the one
 * under its current name stays, at its own place in the order, and names the
 * other as "formerly". When neither is known to be the old name the first
 * stays. An old name with no current name beside it stays as it is (marked
 * `oldName`), or, in a search, moves below the other matches so it never
 * leads.
 */
export function foldRenames<T>(
  items: readonly T[],
  {
    nameOf,
    sameRepository,
    isOldName,
    sinkOldNames = false,
  }: {
    nameOf: (item: T) => RepoNameParts;
    sameRepository: (left: T, right: T) => boolean;
    /** True for an old name, false for a current one, undefined if unknown. */
    isOldName: (item: T) => boolean | undefined;
    sinkOldNames?: boolean;
  },
): FoldedItem<T>[] {
  const dropped = new Set<number>();
  const formerly = new Map<number, RepoNameParts>();
  for (let left = 0; left < items.length; left++) {
    if (dropped.has(left)) continue;
    for (let right = left + 1; right < items.length; right++) {
      if (dropped.has(right)) continue;
      const a = items[left]!;
      const b = items[right]!;
      if (!sameRepository(a, b)) continue;
      const aOld = isOldName(a);
      const bOld = isOldName(b);
      if (aOld === true && bOld !== true) {
        // The later one is the current name: it stays, at its own place.
        dropped.add(left);
        formerly.set(right, nameOf(a));
        break;
      }
      dropped.add(right);
      if (bOld === true && aOld !== true) formerly.set(left, nameOf(b));
    }
  }
  const kept: FoldedItem<T>[] = [];
  const sunk: FoldedItem<T>[] = [];
  items.forEach((item, index) => {
    if (dropped.has(index)) return;
    const was = formerly.get(index);
    if (was) {
      kept.push({ item, formerly: was });
      return;
    }
    if (isOldName(item) === true) {
      (sinkOldNames ? sunk : kept).push({ item, oldName: true });
      return;
    }
    kept.push({ item });
  });
  return [...kept, ...sunk];
}

const lower = (value: string) => value.trim().toLowerCase();

/**
 * Two browse listings of one project: the same repository name under
 * different owners, exactly one marked as an old name, and star counts read
 * at different times but close.
 */
function sameBrowseRepository(
  left: BrowseIndexEntry,
  right: BrowseIndexEntry,
): boolean {
  if (lower(left.repo) !== lower(right.repo)) return false;
  if (lower(left.username) === lower(right.username)) return false;
  if ((left.renamed === true) === (right.renamed === true)) return false;
  if (left.language && right.language && left.language !== right.language)
    return false;
  const a = left.stargazerCount;
  const b = right.stargazerCount;
  if (a === null || b === null) return a === b;
  const most = Math.max(a, b);
  return most === 0 || Math.abs(a - b) / most <= 0.2;
}

/** A browse page's listings, one per repository. */
export function foldBrowseEntries<T extends BrowseIndexEntry>(
  items: readonly T[],
  { searching }: { searching: boolean },
): FoldedItem<T>[] {
  return foldRenames(items, {
    nameOf: (item) => ({ username: item.username, repo: item.repo }),
    sameRepository: sameBrowseRepository,
    isOldName: (item) => item.renamed === true,
    sinkOldNames: searching,
  });
}
