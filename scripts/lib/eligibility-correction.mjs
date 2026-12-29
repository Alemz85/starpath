/**
 * eligibility-correction.mjs — correct the eligibility of a listing that was
 * already evaluated, when a person learns what the posting left out (an
 * application form that names a start date, a recruiter's answer).
 *
 * The status lives in three places: the scouting.md row, the listing's latest
 * score-history.tsv row and its report-summaries.tsv row. Editing one by hand
 * left the others saying the old thing, so they are changed together
 * (scripts/set-eligibility.mjs holds the locks). Match and the Ease dimensions
 * stay; only the amber penalty in Ease, the verdict and the tier follow.
 * Pure: no fs here.
 */

import { AMBER_EASE_PENALTY, AMBER_EASE_PENALTY_MAX, computePriority } from './score-bands.mjs'
import { HISTORY_COLUMNS, SUMMARY_COLUMNS } from './score-rows.mjs'
import { postingKey } from './evaluated-before.mjs'
import {
  companyKey, formatEligibilityCell, formatScoutingRow, normalizeRoleForIndex, parseScoutingRow,
  promotionHintForVerdict, toNumber, verdictFromCells,
} from './scouting-core.mjs'

const penalty = (ambers) => Math.min(ambers * AMBER_EASE_PENALTY, AMBER_EASE_PENALTY_MAX)
const ambersIn = (flags) => (String(flags ?? '').match(/(^|;)[a-z_]+:amber:/g) ?? []).length
const clean = (s) => String(s ?? '').replace(/[\t\r\n|;]+/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * @param files { scouting, history, summaries } texts
 * @param fix   { num, status, reason, check, url }
 * @returns {{ files, before, after, report }}
 */
export function correctEligibility({ scouting, history, summaries = '' }, { num, status, reason = '', check = 'other', url = null }) {
  if (!['green', 'amber', 'red'].includes(status)) throw new Error('status must be green, amber or red')
  const why = clean(reason)
  if (status !== 'green' && !why) throw new Error(`${status} needs a --reason`)
  if (!/^[a-z_]+$/.test(check)) throw new Error('--check is one word, e.g. start_date')

  const sLines = scouting.split('\n')
  const hits = sLines.flatMap((l, i) => (parseScoutingRow(l)?.num === Number(num) ? [i] : []))
  if (hits.length !== 1) throw new Error(hits.length ? `#${num} appears ${hits.length} times in scouting.md` : `no #${num} in scouting.md`)
  const row = parseScoutingRow(sLines[hits[0]])
  const same = (company, role) => companyKey(company) === companyKey(row.company) && normalizeRoleForIndex(role) === normalizeRoleForIndex(row.role)

  // The latest score row of this listing; of several postings under one name, the one --url picks.
  const hLines = history.split('\n')
  const at = Object.fromEntries(HISTORY_COLUMNS.map((c, i) => [c, i]))
  const cells = hLines.map((l) => l.split('\t'))
  const rows = cells.flatMap((c, i) => (i > 0 && same(c[at.company] ?? '', c[at.role] ?? '') && (!url || postingKey(c[at.url]) === postingKey(url)) ? [i] : []))
  if (!rows.length) throw new Error(`no score-history row for ${row.company}: ${row.role}`)
  if (new Set(rows.map((i) => postingKey(cells[i][at.url]))).size > 1) throw new Error('several postings share this name: pick one with --url')
  const h = rows.reduce((a, b) => (cells[b][at.date] >= cells[a][at.date] ? b : a))
  const c = cells[h]

  const match = toNumber(c[at.match])
  const oldEase = toNumber(c[at.ease])
  const ambers = status === 'amber' ? 1 : 0
  const ease = oldEase === null ? null
    : Math.round(Math.min(10, Math.max(1, oldEase + penalty(ambersIn(c[at.eligibility_flags])) - penalty(ambers))) * 100) / 100
  if (status !== 'red' && (match === null || ease === null)) throw new Error('this listing was never scored (it was blocked): re-evaluate it instead')
  const { verdict, tier } = verdictFromCells({ match, ease, eligibility: status })

  const before = { eligibility: c[at.eligibility], ease: oldEase, verdict: c[at.verdict], tier: c[at.tier] }
  const set = (o) => { for (const [k, v] of Object.entries(o)) c[at[k]] = v === null ? '' : String(v) }
  set({ eligibility: status, eligibility_flags: status === 'green' ? '' : `${check}:${status}:${why}`, ease, priority: verdict === 'blocked' ? null : computePriority(match, ease), verdict, tier })
  hLines[h] = c.join('\t')

  const hint = /^PROMOTED/i.test(row.hint) ? row.hint : promotionHintForVerdict(verdict)
  sLines[hits[0]] = formatScoutingRow({ ...row, ease: row.easeNum === null || ease === null ? row.ease : String(ease), eligibility: formatEligibilityCell(status, [why]), tier, hint })

  const mLines = summaries.split('\n')
  const m = Object.fromEntries(SUMMARY_COLUMNS.map((k, i) => [k, i]))
  mLines.forEach((l, i) => {
    const s = l.split('\t')
    if (s[m.date] !== c[at.date] || !same(s[m.company] ?? '', s[m.role] ?? '')) return
    Object.assign(s, { [m.eligibility]: status, [m.verdict]: verdict, [m.tier]: tier, ...(ease === null ? {} : { [m.ease]: String(ease) }) })
    mLines[i] = s.join('\t')
  })

  return {
    files: { scouting: sLines.join('\n'), history: hLines.join('\n'), summaries: mLines.join('\n') },
    before, after: { eligibility: status, ease, verdict, tier }, company: row.company, role: row.role,
    report: /\]\(([^)]+)\)/.exec(row.report ?? '')?.[1] ?? null,
  }
}
