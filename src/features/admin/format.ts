// Small formatting rules the operator dashboard (workers/admin) shares.

/** A country's flag emoji from its ISO code; a globe when unknown. */
export function flag(country: string): string {
  if (!/^[A-Z]{2}$/.test(country)) return "🌐";
  return String.fromCodePoint(
    ...[...country].map((letter) => 127397 + letter.charCodeAt(0)),
  );
}

/** Counts by label, largest first; beyond `top`, the rest become "Other". */
export function tally<T>(
  items: T[],
  key: (item: T) => string,
  top: number,
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = key(item);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length <= top) return sorted;
  const rest = sorted.slice(top).reduce((sum, [, count]) => sum + count, 0);
  return [...sorted.slice(0, top), ["Other", rest]];
}

const countryNames = new Intl.DisplayNames(["en"], { type: "region" });

/** @public Read by the dashboard (workers/admin). */
export function countryName(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return "Unknown";
  try {
    return countryNames.of(code) ?? code;
  } catch {
    return code;
  }
}
