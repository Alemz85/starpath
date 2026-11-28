// Per-listing marks the user sets from the Database and Reports: Hide and
// Discard. Both are flat TSV logs in the data root, one row per listing:
//
//   data/hidden.tsv     company \t role \t date   — decluttering only. The
//                       listing stays in every tracker and comes back with
//                       "Show hidden" or Unhide (the row is removed).
//   data/discarded.tsv  company \t role \t date   — gone for good. The listing
//                       leaves the Database and Reports; a tracked application
//                       is also moved to Discarded through the status ledger.
//
// Rows are keyed by `livenessKey(company, role)`, the same key the liveness
// and status maps use. Pure string → string functions so the store only owns
// the file I/O.

import { livenessKey } from './scanHistory'

export const LISTING_MARKS_HEADER = 'company\trole\tdate'

/** The set of listing keys in a marks file (header skipped, blank and short
 *  rows ignored). */
export function parseListingMarks(raw: string | null): Set<string> {
  const out = new Set<string>()
  if (!raw) return out
  const lines = raw.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split('\t')
    const company = (cells[0] ?? '').trim()
    const role    = (cells[1] ?? '').trim()
    if (!company || !role) continue
    out.add(livenessKey(company, role))
  }
  return out
}

/** Tabs and newlines would break the row; the tracker never has them, but a
 *  pasted role might. */
const cell = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim()

/** The file with this listing added (unchanged when it is already there). */
export function addListingMark(raw: string | null, company: string, role: string, date: string): string {
  const existing = raw ?? ''
  if (parseListingMarks(existing).has(livenessKey(company, role))) return existing
  const row = `${cell(company)}\t${cell(role)}\t${date}`
  return existing.trim()
    ? `${existing.trimEnd()}\n${row}\n`
    : `${LISTING_MARKS_HEADER}\n${row}\n`
}

/** The file without this listing (every matching row; unchanged when absent). */
export function removeListingMark(raw: string | null, company: string, role: string): string {
  const existing = raw ?? ''
  if (!existing) return existing
  const key = livenessKey(company, role)
  const lines = existing.split('\n')
  const kept = lines.filter((line, i) => {
    if (i === 0) return true
    const [c, r] = line.split('\t')
    return !(c && r && livenessKey(c, r) === key)
  })
  return kept.length === lines.length ? existing : kept.join('\n')
}
