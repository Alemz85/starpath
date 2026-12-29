/**
 * evaluated-before.mjs — was this listing already evaluated? The duplicate rule
 * of the evaluation side, as code (batch/batch-prompt.md, modes/pipeline.md
 * § 2b and modes/scouting.md state the same rule for agents).
 *
 * A listing is a duplicate only when data/score-history.tsv holds
 *   - the SAME POSTING (same URL or ATS posting id) scored less than 6 months ago, or
 *   - the same company + role + CITY scored less than 30 days ago.
 * Another city, or the same role and city last scored longer ago under another
 * URL (yearly programmes come back that way), is a listing to evaluate: the
 * scanner lets those through on purpose.
 *
 * An unknown city on either side matches every city, as in the scanner
 * (lib/location-identity.mjs). Pure: no IO, no clock.
 */

import { parsePostingUrl } from './ats-url.mjs'
import { REOPEN_AFTER_DAYS, daysBetween, locationTokens } from './location-identity.mjs'
import { canonicalizeUrl, companyRoleKey } from './merge-staging-core.mjs'

export const SAME_POSTING_DAYS = 183
export const SAME_CITY_DAYS = REOPEN_AFTER_DAYS

/** One key per posting: its ATS id when the URL names one, else the canonical URL. '' without a listing URL. */
export function postingKey(url) {
  if (!/^https?:\/\//.test(String(url ?? ''))) return ''
  const p = parsePostingUrl(url)
  return p ? `${p.ats}:${p.org}:${p.id}`.toLowerCase() : canonicalizeUrl(url)
}

/** Index parsed score-history rows (targeting-core › parseScoreHistory) for `findDuplicate`. */
export function indexEvaluations(rows) {
  const byPosting = new Map()
  const byRole = new Map()
  const add = (map, key, row) => {
    if (!key) return
    if (map.has(key)) map.get(key).push(row)
    else map.set(key, [row])
  }
  for (const r of rows ?? []) {
    add(byPosting, postingKey(r.url), r)
    // "n/d" is how the log writes an unknown place.
    const places = /^(n\/?d|—|-)?$/i.test(String(r.location ?? '').trim()) ? new Set() : locationTokens([r.location])
    add(byRole, companyRoleKey(r.company, r.role), { date: r.date, places })
  }
  return { byPosting, byRole }
}

/**
 * Why a listing counts as already evaluated on `today` (YYYY-MM-DD):
 * 'same posting', 'same role and city', or null when it should be evaluated.
 *
 * @param {ReturnType<typeof indexEvaluations>|undefined} index
 * @param {{url?: string, company?: string, title?: string, locations?: string[]}} listing
 */
export function findDuplicate(index, { url, company, title, locations = [] }, today) {
  if (!index) return null
  const within = (row, days) => daysBetween(row.date, today) < days
  if ((index.byPosting.get(postingKey(url)) ?? []).some((r) => within(r, SAME_POSTING_DAYS))) return 'same posting'
  const places = locationTokens(locations)
  const sameCity = (r) => !places.size || !r.places.size || [...places].some((p) => r.places.has(p))
  const siblings = index.byRole.get(companyRoleKey(company, title)) ?? []
  return siblings.some((r) => within(r, SAME_CITY_DAYS) && sameCity(r)) ? 'same role and city' : null
}
