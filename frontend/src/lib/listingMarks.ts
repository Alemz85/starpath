// Per-listing marks the user sets from the Database and Reports: Hide and
// Discard. Both are flat TSV logs in the data root, one row per mark:
//
//   data/hidden.tsv     company \t role \t date \t url — decluttering only. The
//                       listing stays in every tracker and comes back with
//                       "Show hidden" or Unhide (the row is removed).
//   data/discarded.tsv  company \t role \t date \t url — gone for good. The
//                       listing leaves the Database and Reports; a tracked
//                       application is also moved to Discarded through the
//                       status ledger.
//
// What a mark covers (company + role alone is not a posting: the same title
// comes back for another city, or next year):
//   1. the same posting URL, whenever it was evaluated;
//   2. evaluations of that company + role dated on or before the mark, and so
//      every later re-evaluation of their URLs.
// An evaluation dated after the mark with another URL is a new posting: shown.
// Rows written before the url column have three cells; rule 2 covers them.
//
// Pure string → string functions so the store only owns the file I/O.

import { normalizeUrl } from './listingUrl'
import { livenessKey } from './scanHistory'

export const LISTING_MARKS_HEADER = 'company\trole\tdate\turl'

export interface ListingMark { company: string; role: string; date: string; url: string }

/** One evaluation (a score-history row), or a report standing in for one. */
export interface MarkedListing { company: string; role: string; date?: string; url?: string }

/** Which evaluations a marks file covers, given the evaluations on record. */
export interface ListingMarks {
  /** Rows in the file. */
  readonly size: number
  /** Is this evaluation covered by a mark? */
  covers(listing: MarkedListing): boolean
  /** By `livenessKey(company, role)` alone, for callers that know nothing
   *  else: true when the listing's newest evaluation is covered. */
  has(key: string): boolean
}

/** A comparable posting URL, or '' when the cell holds no web address. */
const urlKey = (raw: string | undefined): string =>
  /^https?:\/\//i.test((raw ?? '').trim()) ? normalizeUrl(raw as string) : ''

const dayOf = (raw: string | undefined): string => (raw ?? '').trim().slice(0, 10)

function parseRow(line: string): ListingMark | null {
  const [company = '', role = '', date = '', url = ''] = line.split('\t').map(c => c.trim())
  return company && role ? { company, role, date, url } : null
}

/** The marks in a file (header skipped, blank and short rows ignored). */
export function parseListingMarks(raw: string | null): ListingMark[] {
  return (raw ?? '').split('\n').slice(1).map(parseRow).filter((m): m is ListingMark => m != null)
}

/** Rule 2's name + date half: the mark is on this company + role, and the
 *  evaluation is not newer than it. A mark with no date covers the name. */
function coversByDate(mark: ListingMark, listing: MarkedListing): boolean {
  if (livenessKey(mark.company, mark.role) !== livenessKey(listing.company, listing.role)) return false
  return !mark.date || dayOf(listing.date) <= dayOf(mark.date)
}

/** Every posting URL one mark covers. */
function coveredUrls(mark: ListingMark, history: readonly MarkedListing[]): Set<string> {
  const urls = new Set([urlKey(mark.url)])
  for (const r of history) if (coversByDate(mark, r)) urls.add(urlKey(r.url))
  urls.delete('')
  return urls
}

/** Index a marks file against the evaluations on record (score history). */
export function indexListingMarks(raw: string | null, history: readonly MarkedListing[]): ListingMarks {
  const marks = parseListingMarks(raw)
  const byKey = new Map<string, ListingMark[]>()
  for (const m of marks) {
    const k = livenessKey(m.company, m.role)
    byKey.set(k, [...(byKey.get(k) ?? []), m])
  }
  const newest = new Map<string, MarkedListing>()
  const urls = new Set(marks.map(m => urlKey(m.url)))
  for (const r of history) {
    const k = livenessKey(r.company, r.role)
    if (dayOf(r.date) >= dayOf(newest.get(k)?.date)) newest.set(k, r)
    if (byKey.get(k)?.some(m => coversByDate(m, r))) urls.add(urlKey(r.url))
  }
  urls.delete('')

  const covers = (l: MarkedListing): boolean =>
    urls.has(urlKey(l.url)) ||
    (byKey.get(livenessKey(l.company, l.role)) ?? []).some(m => coversByDate(m, l))
  return {
    size: marks.length,
    covers,
    has: key => { const r = newest.get(key); return r ? covers(r) : byKey.has(key) },
  }
}

/** The listing a caller means when it names only company + role: its newest
 *  evaluation. A caller that passes the date or URL keeps what it said. */
export function resolveMarkedListing(listing: MarkedListing, history: readonly MarkedListing[]): MarkedListing {
  if (listing.date || listing.url) return listing
  const key = livenessKey(listing.company, listing.role)
  let hit: MarkedListing | null = null
  for (const r of history) {
    if (livenessKey(r.company, r.role) === key && (!hit || dayOf(r.date) >= dayOf(hit.date))) hit = r
  }
  return hit ? { ...listing, date: hit.date, url: hit.url } : listing
}

/** Tabs and newlines would break the row; the tracker never has them, but a
 *  pasted role might. */
const cell = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim()

/** The file with this listing marked today (unchanged when a mark already
 *  covers it). An older three-column header gains the url column; its rows
 *  stay as they are. */
export function addListingMark(
  raw: string | null, listing: MarkedListing, today: string, history: readonly MarkedListing[],
): string {
  const existing = raw ?? ''
  if (indexListingMarks(existing, history).covers(listing)) return existing
  const url = urlKey(listing.url) ? cell(listing.url as string) : ''
  const row = [cell(listing.company), cell(listing.role), today, url].join('\t')
  const rows = existing.trim() ? existing.trimEnd().split('\n').slice(1) : []
  return [LISTING_MARKS_HEADER, ...rows, row].join('\n') + '\n'
}

/** The file without the marks that cover this listing (unchanged when none
 *  does). A mark on another posting of the same title stays. */
export function removeListingMark(
  raw: string | null, listing: MarkedListing, history: readonly MarkedListing[],
): string {
  const existing = raw ?? ''
  const lines = existing.split('\n')
  const url = urlKey(listing.url)
  const kept = lines.filter((line, i) => {
    const mark = i === 0 ? null : parseRow(line)
    if (!mark) return true
    return !(coversByDate(mark, listing) || (url !== '' && coveredUrls(mark, history).has(url)))
  })
  return kept.length === lines.length ? existing : kept.join('\n')
}
