// The one "sort by score" key for listing lists (Database, Reports): the mean
// of Match and Ease. A sort key only, never shown as a number (DESIGN-meta
// § Match · Ease). A listing without both scores (blocked, unscored) has no
// key and goes last whichever way the list is sorted.

export function scoreSortKey(match: number | null | undefined, ease: number | null | undefined): number | null {
  if (match == null || ease == null || !Number.isFinite(match) || !Number.isFinite(ease)) return null
  return (match + ease) / 2
}

/** Comparator on score keys: higher first under `desc`, lower first under
 *  `asc`, a missing key last either way. */
export function compareScoreKeys(a: number | null, b: number | null, order: 'asc' | 'desc' = 'desc'): number {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  return order === 'desc' ? b - a : a - b
}
