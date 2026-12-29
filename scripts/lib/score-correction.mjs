/**
 * score-correction.mjs — change a judged dimension of an evaluated listing
 * when a person (or a chat talking to them) sees it was scored too high or too
 * low. The dimension changes, never the total: Match, Ease, Priority, the
 * verdict and the tier are recomputed from it with the profile's own rules, so
 * a corrected score still explains itself, and the next evaluation starts from
 * the corrected dimensions (lib/prior-score.mjs).
 *
 * Changes the scouting.md row, the listing's latest score-history.tsv row and
 * its report-summaries.tsv row together, and says why in the row's Notes.
 * scripts/adjust-score.mjs holds the locks and carries the change into the
 * report file and applications.md. Pure: no fs here.
 */

import { rowIsIntern } from './calibration-advisor.mjs'
import { isDreamCompany, matchPreference } from './calibration.mjs'
import { postingKey } from './evaluated-before.mjs'
import { DIM_LABELS } from './explain-score.mjs'
import { PRIOR_DIMS } from './prior-score.mjs'
import {
  EASE_DIMS, HYGIENE_DIMS, MOTIVATOR_DIMS, VERDICT_ACTIONS, VERDICT_LABELS,
  computePriority, resolvePayPolicy, rollupEase, rollupMatch,
} from './score-bands.mjs'
import { HISTORY_COLUMNS, SUMMARY_COLUMNS } from './score-rows.mjs'
import {
  companyKey, formatScoutingRow, normalizeRoleForIndex, parseScoutingRow,
  promotionHintForVerdict, toNumber, verdictFromCells,
} from './scouting-core.mjs'

/** What may be corrected: every judged dimension. Salary is computed, not judged. */
export const CORRECTABLE_DIMS = PRIOR_DIMS
const MATCH_SIDE = [...MOTIVATOR_DIMS, ...HYGIENE_DIMS]

const at = Object.fromEntries(HISTORY_COLUMNS.map((c, i) => [c, i]))
const ambersIn = (flags) => (String(flags ?? '').match(/(^|;)[a-z_]+:amber:/g) ?? []).length
const clean = (s) => String(s ?? '').replace(/[\t\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim()
const near = (a, b) => Math.abs(a - b) < 0.011

/** `["competition=5"]` → `{ competition: 5 }`; throws on an unknown name or a value outside 1–10. */
export function parseChanges(sets) {
  const out = {}
  for (const s of sets) {
    const [, dim, value] = /^([a-z_]+)=(.+)$/.exec(s) ?? []
    if (!CORRECTABLE_DIMS.includes(dim)) throw new Error(`unknown dimension in "${s}"; use one of: ${CORRECTABLE_DIMS.join(', ')}`)
    const n = Number(value)
    if (!Number.isInteger(n) || n < 1 || n > 10) throw new Error(`${dim} must be a whole number from 1 to 10`)
    out[dim] = n
  }
  return out
}

/** The listing's scouting row and its latest score-history row. */
export function findListing({ scouting, history }, { num, url = null }) {
  const sLines = scouting.split('\n')
  const hits = sLines.flatMap((l, i) => (parseScoutingRow(l)?.num === Number(num) ? [i] : []))
  if (hits.length !== 1) throw new Error(hits.length ? `#${num} appears ${hits.length} times in scouting.md` : `no #${num} in scouting.md`)
  const row = parseScoutingRow(sLines[hits[0]])
  const same = (company, role) => companyKey(company) === companyKey(row.company) && normalizeRoleForIndex(role) === normalizeRoleForIndex(row.role)

  const hLines = history.split('\n')
  const cells = hLines.map((l) => l.split('\t'))
  let rows = cells.flatMap((c, i) => (i > 0 && same(c[at.company] ?? '', c[at.role] ?? '') && (!url || postingKey(c[at.url]) === postingKey(url)) ? [i] : []))
  if (!rows.length) throw new Error(`no score-history row for ${row.company}: ${row.role}`)
  const postings = (list) => new Set(list.map((i) => postingKey(cells[i][at.url]))).size
  // Same title in several cities: the row whose scores this listing shows is the one meant.
  if (postings(rows) > 1) rows = rows.filter((i) => toNumber(cells[i][at.match]) === row.matchNum && toNumber(cells[i][at.ease]) === row.easeNum)
  if (postings(rows) !== 1) throw new Error('several postings share this name: pick one with --url')
  const h = rows.reduce((a, b) => (cells[b][at.date] >= cells[a][at.date] ? b : a))
  return { sLines, s: hits[0], row, hLines, h, cells: cells[h], same }
}

/** The current dimension scores, for choosing what to change. */
export function describeListing(files, pick) {
  const { row, cells: c } = findListing(files, pick)
  return {
    company: row.company, role: row.role, match: toNumber(c[at.match]), ease: toNumber(c[at.ease]),
    verdict: c[at.verdict], tier: c[at.tier], eligibility: c[at.eligibility], url: c[at.url],
    dims: Object.fromEntries([...MATCH_SIDE, ...EASE_DIMS].map((d) => [d, toNumber(c[at[d]])])),
  }
}

/**
 * @param files   { scouting, history, summaries } texts
 * @param fix     { num, changes: { dimension: 1–10 }, reason, url, date }
 * @param profile { scoring, calibration } blocks of user/profile.yml
 */
export function correctScore({ scouting, history, summaries = '' }, { num, changes, reason, url = null, date }, { scoring = {}, calibration = {} } = {}) {
  const why = clean(reason)
  if (!why) throw new Error('a correction needs a --reason')
  const found = findListing({ scouting, history }, { num, url })
  const { sLines, s, row, hLines, h, cells: c, same } = found

  const dims = Object.fromEntries([...MATCH_SIDE, ...EASE_DIMS].map((d) => [d, toNumber(c[at[d]])]))
  const oldMatch = toNumber(c[at.match])
  const oldEase = toNumber(c[at.ease])
  if (oldMatch === null || oldEase === null || Object.values(dims).some((v) => v === null)) {
    throw new Error('this listing was never scored (it was blocked): re-evaluate it instead')
  }
  const moved = Object.entries(changes).filter(([d, v]) => dims[d] !== v).map(([dimension, to]) => ({ dimension, label: DIM_LABELS[dimension], from: dims[dimension], to }))
  if (!moved.length) throw new Error('nothing to change: the listing already has these scores')
  const next = { ...dims, ...changes }

  // Match: today's profile rules. Whether pay counted as an intern's is not
  // stored, so when the contract type doesn't reproduce the stored Match and
  // the other reading does, that one was used.
  const matchOf = (d, intern) => rollupMatch(d, {
    weights: scoring.match_weights, is_intern: intern, pay: resolvePayPolicy(scoring.pay_by_role_type, intern),
    dream: isDreamCompany(row.company, calibration), preference: matchPreference(row.company, calibration).bonus,
  }).score
  const guess = rowIsIntern({ employment_type: c[at.employment_type] })
  const intern = !near(matchOf(dims, guess), oldMatch) && near(matchOf(dims, !guess), oldMatch) ? !guess : guess
  const easeOf = (d) => rollupEase(d, { weights: scoring.ease_weights, amber_count: ambersIn(c[at.eligibility_flags]) }).score

  const touches = (side) => moved.some((m) => side.includes(m.dimension))
  const match = touches(MATCH_SIDE) ? matchOf(next, intern) : oldMatch
  const ease = touches(EASE_DIMS) ? easeOf(next) : oldEase
  // An old row can predate a rule change; its new total then moves for that too.
  const rulesMoved = (touches(MATCH_SIDE) && !near(matchOf(dims, intern), oldMatch)) || (touches(EASE_DIMS) && !near(easeOf(dims), oldEase))

  const { verdict, tier } = verdictFromCells({ match, ease, eligibility: c[at.eligibility] })
  const before = { match: oldMatch, ease: oldEase, verdict: c[at.verdict], tier: c[at.tier] }
  const after = { match, ease, verdict, tier }

  for (const { dimension, to } of moved) c[at[dimension]] = String(to)
  Object.assign(c, { [at.match]: String(match), [at.ease]: String(ease), [at.priority]: verdict === 'blocked' ? '' : String(computePriority(match, ease)), [at.verdict]: verdict, [at.tier]: tier })
  hLines[h] = c.join('\t')

  const note = `Corrected ${date}: ${moved.map((m) => `${m.label} ${m.from}→${m.to}`).join(', ')} (${why})`
  const hint = /^PROMOTED/i.test(row.hint) ? row.hint : promotionHintForVerdict(verdict)
  sLines[s] = formatScoutingRow({ ...row, match: String(match), ease: String(ease), tier, hint, notes: [row.notes, note].filter(Boolean).join(' · ') })

  const m = Object.fromEntries(SUMMARY_COLUMNS.map((k, i) => [k, i]))
  const mLines = summaries.split('\n').map((l) => {
    const cell = l.split('\t')
    if (cell[m.date] !== c[at.date] || !same(cell[m.company] ?? '', cell[m.role] ?? '') || toNumber(cell[m.match]) !== oldMatch || toNumber(cell[m.ease]) !== oldEase) return l
    Object.assign(cell, { [m.match]: String(match), [m.ease]: String(ease), [m.verdict]: verdict, [m.tier]: tier })
    return cell.join('\t')
  })

  return {
    files: { scouting: sLines.join('\n'), history: hLines.join('\n'), summaries: mLines.join('\n') },
    row: { ...row, hint, tier }, company: row.company, role: row.role, url: c[at.url],
    moved, before, after, rulesMoved, reason: why, date,
  }
}

const verdictLine = (v) => [VERDICT_LABELS[v] ?? v, VERDICT_ACTIONS[v]].filter(Boolean).join(' — ')
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The report with the corrected numbers: its header, the changed table cells
 * and rollups, and a dated line under `## Score corrections`. The argument the
 * evaluator wrote is left as it was; the new section says what overrides it.
 */
export function correctReport(text, { moved, before, after, reason, date }) {
  let out = text
    .replace(/^(\*\*(?:Match|Want):\*\*\s*)[\d.]+/m, (_, head) => head + after.match)
    .replace(/^(\*\*(?:Match|Want):.*\*\*Ease:\*\*\s*)[\d.]+/m, (_, head) => head + after.ease)
    .replace(/^(\*\*Tier:\*\*\s*)T\d/m, `$1${after.tier}`)
  if (after.verdict !== before.verdict) out = out.replace(/^(\*\*Verdict:\*\*\s*).*$/m, `$1${verdictLine(after.verdict)}`)
  const setCell = (name, value) => { out = out.replace(new RegExp(`^(\\|\\s*\\**${esc(name)}\\s*\\([a-z]+\\)\\**\\s*\\|\\s*\\**)[\\d.]+`, 'm'), (_, head) => head + value) }
  for (const { label, to } of moved) setCell(label, to)
  setCell('Match', after.match)
  setCell('Ease', after.ease)

  const label = (v) => VERDICT_LABELS[v] ?? v
  const totals = [['Match', before.match, after.match], ['Ease', before.ease, after.ease]].filter(([, a, b]) => a !== b).map(([k, a, b]) => `${k} ${a} → ${b}`)
  if (before.verdict !== after.verdict) totals.push(`${label(before.verdict)} → ${label(after.verdict)}`)
  const line = `- ${date}: ${moved.map((x) => `${x.label} ${x.from} → ${x.to}`).join(', ')}. ${totals.length ? `${totals.join(', ')}. ` : ''}${reason}`
  if (/^## Score corrections$/m.test(out)) return out.replace(/^## Score corrections\n+/m, (head) => `${head}${line}\n`)
  const section = `## Score corrections\n\n${line}\n`
  // The salary math stays the report's last line.
  const footer = out.search(/^Salary math:/m)
  return footer === -1 ? `${out.trimEnd()}\n\n${section}` : `${out.slice(0, footer).trimEnd()}\n\n${section}\n${out.slice(footer)}`
}
