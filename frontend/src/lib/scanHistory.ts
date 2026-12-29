// Scan-history derivations — pure functions over data/scan-history.tsv, plus
// the canonical entity-key builder.
//
// Extracted from store/data.ts so they're (a) testable and (b) deterministic:
// `deriveLiveness` and `countScansThisMonth` take an injectable `now` instead
// of reaching for `new Date()` internally, so a test can pin "today" and
// assert the exact threshold behaviour. The store calls them with the default
// (real clock) and owns only the file I/O.

import { postingKey } from './listingUrl'
import { localToday } from './today'

export type Liveness = 'active' | 'stale' | 'closed'

const DAY_MS = 1000 * 60 * 60 * 24

// Liveness thresholds, in days since a listing was last seen in a scan.
//   < ACTIVE_WITHIN_DAYS         → active
//   < STALE_WITHIN_DAYS          → stale
//   ≥ STALE_WITHIN_DAYS / unseen → closed
export const ACTIVE_WITHIN_DAYS = 14
export const STALE_WITHIN_DAYS = 90

// THE canonical entity key — `company|role`, trimmed + lowercased. Every map
// that keys a listing by (company, role) — the liveness map, the discard
// tombstone set, the application-status map — must build its keys through this
// one function so the format can never drift between call sites. (It used to
// be hand-inlined in ~9 places; a single edit to the format would silently
// have broken every lookup that didn't get updated in lock-step.)
// A `|` in a title reads as `/`: the markdown trackers can't hold a pipe and
// write it that way, the TSVs keep it.
export function livenessKey(company: string, role: string): string {
  const part = (s: string) => s.trim().toLowerCase().replace(/\|/g, '/')
  return `${part(company)}|${part(role)}`
}

// data/discarded.tsv and data/hidden.tsv are parsed by lib/listingMarks.

/** A posting's key in the liveness map; '' when the URL is no web address. */
export function livenessUrlKey(url: string | null | undefined): string {
  const posting = postingKey(url)
  return posting && `url|${posting}`
}

// scan-history.tsv has the posting URL → scan dates; liveness is how recent the
// last one is. The map holds two keys per row: the posting URL, which readers
// try first (two cities of one title are two postings), and company|role for
// listings evaluated under another URL. Read it through `livenessOf`.
//
// `now` is injectable for deterministic tests; defaults to the real clock.
export function deriveLiveness(
  raw: string | null,
  now: Date = new Date(),
): Record<string, Liveness> {
  if (!raw) return {}
  const lines = raw.split('\n')
  if (lines.length < 2) return {}
  const header = lines[0].split('\t')
  const companyIdx = header.indexOf('company')
  const titleIdx   = header.indexOf('title')
  const datesIdx   = header.indexOf('scan_dates')
  const statusIdx  = header.indexOf('status')
  const urlIdx     = header.indexOf('url')
  if (companyIdx < 0 || titleIdx < 0 || datesIdx < 0) return {}

  const out: Record<string, Liveness> = {}

  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split('\t')
    if (row.length < 3) continue
    const company = (row[companyIdx] ?? '').trim()
    const title   = (row[titleIdx] ?? '').trim()
    const dates   = (row[datesIdx] ?? '').split('|').filter(Boolean)
    if (!company || !title || dates.length === 0) continue

    const last = dates[dates.length - 1]
    const lastDate = new Date(last)
    if (Number.isNaN(lastDate.getTime())) continue
    const daysAgo = (now.getTime() - lastDate.getTime()) / DAY_MS

    // A liveness check (scripts/check-liveness.mjs --record) that found the
    // posting gone writes status `expired`: closed now, whatever the scan dates say.
    const expired = statusIdx >= 0 && (row[statusIdx] ?? '').trim() === 'expired'
    const liveness: Liveness =
      expired                      ? 'closed' :
      daysAgo < ACTIVE_WITHIN_DAYS ? 'active' :
      daysAgo < STALE_WITHIN_DAYS  ? 'stale' : 'closed'

    // Keep the freshest verdict if the same key appears in multiple rows.
    for (const key of [livenessKey(company, title), livenessUrlKey(row[urlIdx])]) {
      if (key && (!out[key] || rank(liveness) > rank(out[key]))) out[key] = liveness
    }
  }
  return out
}

function rank(l: Liveness): number {
  return l === 'active' ? 2 : l === 'stale' ? 1 : 0
}

// Count unique scan-run *dates* in the current calendar month. Each row of
// scan-history.tsv has a `scan_dates` column (pipe-separated YYYY-MM-DD list);
// many rows can share a scan date because a single scan adds many URLs at once,
// so we union dates across rows and dedupe before counting.
//
// `now` is injectable for deterministic tests; defaults to the real clock.
export function countScansThisMonth(raw: string | null, now: Date = new Date()): number {
  if (!raw) return 0
  const lines = raw.split('\n')
  if (lines.length < 2) return 0
  const header = lines[0].split('\t')
  const datesIdx = header.indexOf('scan_dates')
  if (datesIdx === -1) return 0

  const monthPrefix = localToday(now).slice(0, 7)  // "YYYY-MM"
  const seen = new Set<string>()
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split('\t')
    const cell = row[datesIdx]
    if (!cell) continue
    for (const d of cell.split('|')) {
      if (d.startsWith(monthPrefix)) seen.add(d)
    }
  }
  return seen.size
}
