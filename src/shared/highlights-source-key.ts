/**
 * The source-key seam for multi-stream highlights (#753 Batch MS-2).
 *
 * A `ShortlistCandidate`, `HighlightPick`, and `ProposedPick` carry an optional
 * `sourceKey`. The canonical persisted form OMITS the key when it is the
 * primary source `"s1"` (or absent), so a single-source run's files stay
 * byte-identical to today. Every comparison normalizes absent → `"s1"` through
 * `normalizeSourceKey`, so a candidate, pick, and id can never be matched
 * across sources by accident.
 */

/** The primary source's key. A run always has at least this one. */
export const PRIMARY_SOURCE_KEY = "s1";

/** Normalize an optional key to the source it names: absent (and empty) means the primary source. */
export function normalizeSourceKey(key: string | undefined): string {
  return key ? key : PRIMARY_SOURCE_KEY;
}

/**
 * The canonical persisted form of a source key: `undefined` for the primary
 * source (so the field is omitted), the key itself otherwise.
 */
export function canonicalSourceKey(key: string | undefined): string | undefined {
  const normalized = normalizeSourceKey(key);
  return normalized === PRIMARY_SOURCE_KEY ? undefined : normalized;
}
