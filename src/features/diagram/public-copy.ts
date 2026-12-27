/**
 * When the public copy of a diagram was stored, or undefined unless the
 * server said the repository is public and the diagram was saved. Anything
 * missing counts as private: the README embeds and the recent list hang on it.
 */
export function publicCopyAt({
  visibility,
  storedAt,
  persistenceWarning,
}: {
  /** As it arrived, so a value this page does not know is never public. */
  visibility: unknown;
  storedAt: unknown;
  /** Set when the run finished but its diagram could not be saved. */
  persistenceWarning?: unknown;
}): string | undefined {
  return visibility === "public" &&
    !persistenceWarning &&
    typeof storedAt === "string" &&
    storedAt
    ? storedAt
    : undefined;
}
