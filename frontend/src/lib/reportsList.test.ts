import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  getScoreBand, ALL_BANDS, BAND_DETAILS, nextBandUp,
  filterReportRows, sortReportRows, corpusBands, bandCounts, groupReportRows, reportCity,
  buildScoreIndex, evaluationsOf, latestEntryFor, matchScore,
  fixabilityScore, isNearMiss,
  reportRowFixability, reportEngineLever,
  type ScoreBand, type ReportRowLike, type FixabilityRow,
} from '@/lib/reportsList'
import { rowLever, replay, leverContextOf, type V2Dims } from '@/lib/tierLevers'
import { makeScoreEntry, makeBlockedEntry } from '@/test-utils/fixtures'
import { TIER_COLORS } from '@/types'
import type { ScoreEntry } from '@/types'

// A report row carries only the handful of fields the grid reads.
function row(over: Partial<ReportRowLike> = {}): ReportRowLike {
  return { company: 'Acme', role: 'Analyst', tier: 'T2', match: 7.5, ease: 7.5, mtime: 0, ...over }
}

// ─── getScoreBand: verdict, never a number cut-off ───────────────────────────

test('getScoreBand prefers the stored verdict', () => {
  assert.equal(getScoreBand(row({ verdict: 'thin', match: 9, ease: 9 })), 'thin')
  assert.equal(getScoreBand(row({ verdict: 'Stretch' })), 'stretch')
})

test('getScoreBand replays the grid from Match / Ease when the verdict is missing', () => {
  assert.equal(getScoreBand(row({ match: 8, ease: 7 })), 'go')
  assert.equal(getScoreBand(row({ match: 8, ease: 6.99 })), 'stretch')
  assert.equal(getScoreBand(row({ match: 8, ease: 4.99 })), 'growth')
  assert.equal(getScoreBand(row({ match: 7.99, ease: 7 })), 'solid')
  assert.equal(getScoreBand(row({ match: 6.5, ease: 5 })), 'thin')
  assert.equal(getScoreBand(row({ match: 6.49, ease: 10 })), 'skip')
})

test('getScoreBand: red eligibility is blocked', () => {
  assert.equal(getScoreBand(row({ match: null, ease: null, eligibility: 'red' })), 'blocked')
})

test('getScoreBand falls back to the folder tier for an orphan report', () => {
  const orphan = (tier: string) => row({ tier, match: null, ease: null })
  assert.equal(getScoreBand(orphan('T1')), 'go')
  assert.equal(getScoreBand(orphan('t2')), 'solid')
  assert.equal(getScoreBand(orphan('T3')), 'growth')
  assert.equal(getScoreBand(orphan('T4')), 'skip')
  assert.equal(getScoreBand(orphan('')), 'skip')
})

test('every band has display details from its tier tokens; ALL_BANDS is best → worst', () => {
  assert.deepEqual([...ALL_BANDS], ['go', 'stretch', 'solid', 'growth', 'thin', 'skip', 'blocked'])
  assert.equal(BAND_DETAILS.go.label, 'Strong fit')
  assert.equal(BAND_DETAILS.go.text, TIER_COLORS.T1.text)
  assert.equal(BAND_DETAILS.stretch.bg, TIER_COLORS.T2.bg)
  assert.equal(BAND_DETAILS.growth.border, TIER_COLORS.T3.border)
  assert.equal(BAND_DETAILS.blocked.text, TIER_COLORS.T4.text)
  for (const b of ALL_BANDS) assert.ok(BAND_DETAILS[b]?.label, `${b} has a label`)
})

test('nextBandUp walks the better-cell order; go and blocked have none', () => {
  assert.equal(nextBandUp('skip'), 'thin')
  assert.equal(nextBandUp('thin'), 'growth')
  assert.equal(nextBandUp('stretch'), 'go')
  assert.equal(nextBandUp('go'), null)
  assert.equal(nextBandUp('blocked'), null)
})

// ─── filterReportRows ────────────────────────────────────────────────────────

test('filterReportRows with no query and no bands returns the input untouched', () => {
  const rows = [row(), row({ company: 'Beta' })]
  assert.equal(filterReportRows(rows, {}), rows)
})

test('filterReportRows matches the query against company OR role, case-insensitively, trimmed', () => {
  const rows = [
    row({ company: 'Initech', role: 'Risk Analyst' }),
    row({ company: 'Acme', role: 'ML Engineer' }),
    row({ company: 'Globex', role: 'Data Analyst' }),
  ]
  assert.deepEqual(filterReportRows(rows, { query: '  ANALYST ' }).map(r => r.company), ['Initech', 'Globex'])
  assert.deepEqual(filterReportRows(rows, { query: 'acme' }).map(r => r.company), ['Acme'])
})

test('filterReportRows treats the band set as an OR multi-select and ANDs the query', () => {
  const rows = [
    row({ company: 'A', match: 9, ease: 9 }),       // go
    row({ company: 'B', match: 8, ease: 6 }),       // stretch
    row({ company: 'C', match: 5, ease: 5 }),       // skip
  ]
  const both = filterReportRows(rows, { bands: new Set<ScoreBand>(['go', 'skip']) })
  assert.deepEqual(both.map(r => r.company), ['A', 'C'])
  assert.deepEqual(filterReportRows(rows, { bands: new Set<ScoreBand>(['go', 'skip']), query: 'c' }).map(r => r.company), ['C'])
  assert.equal(filterReportRows(rows, { bands: new Set() }).length, 3)
  assert.deepEqual(filterReportRows([], { query: 'x' }), [])
})

// ─── sortReportRows ──────────────────────────────────────────────────────────

test('sortReportRows by score sorts on the mean of Match and Ease; blocked/unscored rows last both ways', () => {
  const rows = [
    row({ company: 'Low', match: 6, ease: 6 }),            // 6.0
    row({ company: 'Blocked', match: null, ease: null, eligibility: 'red' }),
    row({ company: 'High', match: 9, ease: 8 }),           // 8.5
    row({ company: 'Lopsided', match: 9, ease: 4.5 }),     // 6.75 (√ would give 6.36)
    row({ company: 'Mid', match: 8, ease: 6, priority: 6.93 }), // 7.0
  ]
  assert.deepEqual(sortReportRows(rows, 'score', 'desc').map(r => r.company), ['High', 'Mid', 'Lopsided', 'Low', 'Blocked'])
  assert.deepEqual(sortReportRows(rows, 'score', 'asc').map(r => r.company), ['Low', 'Lopsided', 'Mid', 'High', 'Blocked'])
})

test('sortReportRows by score falls back to the resolved entry\'s scores', () => {
  const rows: FixabilityRow[] = [
    row({ company: 'Joined', match: 6, ease: 6 }),
    { ...row({ company: 'Resolved', match: null, ease: null }), scoreEntry: makeScoreEntry({ match: 9, ease: 9 }) },
  ]
  assert.deepEqual(sortReportRows(rows, 'score', 'desc').map(r => r.company), ['Resolved', 'Joined'])
})

test('sortReportRows by date keys off mtime', () => {
  const rows = [row({ company: 'Old', mtime: 1 }), row({ company: 'New', mtime: 9 })]
  assert.deepEqual(sortReportRows(rows, 'date', 'desc').map(r => r.company), ['New', 'Old'])
  assert.deepEqual(sortReportRows(rows, 'date', 'asc').map(r => r.company), ['Old', 'New'])
})

test('sortReportRows by tier: T1→T4, unknown last, better verdict first within a tier', () => {
  const rows = [
    row({ company: 'T4', tier: 'T4', match: 5, ease: 5 }),
    row({ company: 'X', tier: 'weird' }),
    row({ company: 'T2thin', tier: 'T2', match: 7, ease: 6 }),
    row({ company: 'T2stretch', tier: 'T2', match: 8.5, ease: 6 }),
    row({ company: 'T1', tier: 'T1', match: 9, ease: 9 }),
  ]
  assert.deepEqual(sortReportRows(rows, 'tier', 'desc').map(r => r.company), ['T1', 'T2stretch', 'T2thin', 'T4', 'X'])
})

test('sortReportRows does not mutate its input', () => {
  const rows = [row({ company: 'B', match: 6, ease: 6 }), row({ company: 'A', match: 9, ease: 9 })]
  const copy = [...rows]
  sortReportRows(rows, 'score', 'desc')
  assert.deepEqual(rows, copy)
})

// ─── corpusBands / bandCounts ────────────────────────────────────────────────

test('corpusBands lists only the bands actually present, in canonical order, deduped', () => {
  const rows = [row({ match: 5, ease: 5 }), row({ match: 9, ease: 9 }), row({ match: 9, ease: 9 }), row({ eligibility: 'red', match: null, ease: null })]
  assert.deepEqual(corpusBands(rows), ['go', 'skip', 'blocked'])
})

test('bandCounts tallies per band and respects the query', () => {
  const rows = [
    row({ company: 'Acme', match: 9, ease: 9 }),
    row({ company: 'Acme', match: 8, ease: 6 }),
    row({ company: 'Globex', match: 9, ease: 9 }),
  ]
  const all = bandCounts(rows)
  assert.equal(all.go, 2)
  assert.equal(all.stretch, 1)
  assert.equal(all.blocked, 0)
  assert.equal(bandCounts(rows, 'globex').go, 1)
  assert.equal(bandCounts(rows, 'globex').stretch, 0)
  assert.ok(Object.values(bandCounts([])).every(n => n === 0))
})

// ─── buildScoreIndex / matchScore ────────────────────────────────────────────

test('matchScore: exact → file-name rule → unique prefix (both directions) → null', () => {
  const entries = [
    makeScoreEntry({ company: 'Acme', role: 'Analyst', match: 6, ease: 6 }),
    makeScoreEntry({ company: 'Acme', role: 'Senior Strategy Associate', match: 7, ease: 7 }),
    makeScoreEntry({ company: 'Globex', role: 'PM', match: 6, ease: 6 }),
    makeScoreEntry({ company: 'Globex', role: 'Data Lead', match: 9, ease: 8 }),
    makeBlockedEntry('x', { company: 'Globex', role: 'Intern' }),
  ]
  const idx = buildScoreIndex(entries)
  assert.equal(matchScore(idx, { company: ' acme ', role: 'ANALYST' })?.role, 'Analyst')
  assert.equal(matchScore(idx, { company: 'Acme', role: 'Senior Strategy' })?.role, 'Senior Strategy Associate')
  assert.equal(matchScore(idx, { company: 'Acme', role: 'Senior Strategy Associate II' })?.role, 'Senior Strategy Associate')
  // No company-wide fallback: an unknown role at a known company stays unscored.
  assert.equal(matchScore(idx, { company: 'Globex', role: 'Something else' }), null)
  assert.equal(matchScore(idx, { company: 'Nope', role: 'x' }), null)
  assert.equal(buildScoreIndex([]).byExact.size, 0)
})

test('matchScore: a report saved without parentheses finds its own listing, never a sibling', () => {
  const entries = [
    makeScoreEntry({ company: 'Nimbus Robotics', role: 'Program Analyst Intern, Lyon 2027', match: 8, ease: 8.25 }),
    makeScoreEntry({ company: 'Nimbus Robotics', role: 'Process Analyst Intern 2027 (Lyon)', match: 8, ease: 7.4 }),
  ]
  const idx = buildScoreIndex(entries)
  // File name "Nimbus Robotics - Process Analyst Intern 2027 Lyon.md"
  const hit = matchScore(idx, { company: 'Nimbus Robotics', role: 'Process Analyst Intern 2027 Lyon' })
  assert.equal(hit?.role, 'Process Analyst Intern 2027 (Lyon)')
  assert.equal(hit?.ease, 7.4)
  // A report for a third listing at the same company borrows nobody's scores.
  assert.equal(matchScore(idx, { company: 'Nimbus Robotics', role: 'Data Analyst Intern (Lisbon)' }), null)
  // A prefix that fits both listings is ambiguous: unscored, not the higher-priority one.
  assert.equal(matchScore(idx, { company: 'Nimbus Robotics', role: 'P' }), null)
})

// ─── fixability / near-miss ──────────────────────────────────────────────────

test('without a scored entry a report is never a near-miss', () => {
  assert.equal(isNearMiss({ ...row() }), false)
  assert.equal(fixabilityScore({ ...row() }), 0)
  const blocked: FixabilityRow = { ...row({ match: null, ease: null, eligibility: 'red' }), scoreEntry: makeBlockedEntry() }
  assert.equal(isNearMiss(blocked), false)
  assert.equal(fixabilityScore(blocked), 0)
})

// ─── Unified engine path (reportsList ↔ tierLevers) ──────────────────────────

const near: V2Dims = {
  growth_mobility: 8, optionality_exit: 8, brand_value: 9, role_content: 7,
  best_cities: 8, salary_adj_city: 6, work_life_balance: 6,
  skills_match: 7, experience_bar: 7, competition: 6,
}
function scored(d: V2Dims, over: Partial<ScoreEntry> = {}): ScoreEntry {
  const base = makeScoreEntry({ ...d, employment_type: 'full-time', ...over })
  const r = replay(d, leverContextOf(base, d))
  return { ...base, match: r.match, ease: r.ease, verdict: r.verdict, ...over }
}

test('DRIFT GUARD: a report row carrying real dims reads identically to the Database', () => {
  const entry = scored(near) // stretch, one step from go
  const fr: FixabilityRow = { ...row({ match: entry.match, ease: entry.ease, verdict: entry.verdict }), scoreEntry: entry }
  const db = rowLever(entry)
  const rep = reportRowFixability(fr)
  assert.equal(rep.nearMiss, db.nearMiss)
  assert.deepEqual(rep.engineLever, db.best)
  assert.deepEqual(reportEngineLever(fr), db.best)
  assert.equal(isNearMiss(fr), true)
})

test('a far row (needs +2) is not a near-miss, and a go row never is', () => {
  const far = scored({ ...near, growth_mobility: 6, optionality_exit: 6, brand_value: 6, role_content: 6, best_cities: 6, skills_match: 6, experience_bar: 6 })
  assert.equal(isNearMiss({ ...row(), scoreEntry: far }), false)
  assert.equal(isNearMiss({ ...row({ match: 9, ease: 9 }), scoreEntry: far }), false)
})

test('sortReportRows by fixable puts the cheapest upgrade first under desc', () => {
  const far = scored({ ...near, growth_mobility: 6, optionality_exit: 6, brand_value: 6, role_content: 6, best_cities: 6, skills_match: 6, experience_bar: 6 })
  const rows: FixabilityRow[] = [
    { ...row({ company: 'None', match: 6, ease: 6 }) },
    { ...row({ company: 'Near' }), scoreEntry: scored(near) },
    { ...row({ company: 'Far' }), scoreEntry: far },
  ]
  assert.deepEqual(sortReportRows(rows, 'fixable', 'desc').map(r => r.company), ['Near', 'Far', 'None'])
  assert.deepEqual(sortReportRows(rows, 'fixable', 'asc').map(r => r.company), ['None', 'Far', 'Near'])
})

// ─── groupReportRows ─────────────────────────────────────────────────────────

test('groupReportRows by company keeps the sort order inside and across groups', () => {
  const rows = [
    row({ company: 'Globex', role: 'A' }),
    row({ company: 'Acme', role: 'B' }),
    row({ company: 'globex', role: 'C' }),
  ]
  const groups = groupReportRows(rows, 'company')
  assert.deepEqual(groups.map(g => g.label), ['Globex', 'Acme'])
  assert.deepEqual(groups[0].rows.map(r => r.role), ['A', 'C'])
})

test('groupReportRows by city files a report under its listing\'s first city, unknown last', () => {
  const at = (role: string, location: string | null): FixabilityRow => ({
    ...row({ role }),
    scoreEntry: location == null ? null : makeScoreEntry({ role, location }),
  })
  const rows = [at('A', null), at('B', 'Lyon, France'), at('C', 'Lyon; Nantes'), at('D', 'Nantes, France')]
  const groups = groupReportRows(rows, 'city')
  assert.deepEqual(groups.map(g => [g.label, g.rows.map(r => r.role)]), [
    ['Lyon', ['B', 'C']],
    ['Nantes', ['D']],
    ['No location', ['A']],
  ])
  assert.equal(reportCity(at('E', '')), null)
})

// ─── One title in two cities ─────────────────────────────────────────────────

const LYON_POST = makeScoreEntry({ company: 'Nimbus Robotics', role: 'Data Graduate', location: 'Lyon, France', url: 'https://jobs.nimbus.test/1', date: '2031-03-01', match: 8, ease: 7, verdict: 'go' })
const PORTO_POST = makeBlockedEntry('x', { company: 'Nimbus Robotics', role: 'Data Graduate', location: 'Porto, Portugal', url: 'https://jobs.nimbus.test/2', date: '2031-03-04' })

test('matchScore: the report\'s posting URL picks its own city; a shared name alone picks none', () => {
  const idx = buildScoreIndex([LYON_POST, PORTO_POST])
  const r = { company: 'Nimbus Robotics', role: 'Data Graduate' }
  assert.equal(matchScore(idx, { ...r, url: `${LYON_POST.url}/` }), LYON_POST)
  assert.equal(matchScore(idx, { ...r, url: PORTO_POST.url }), PORTO_POST)
  assert.equal(matchScore(idx, r), null)
  assert.equal(matchScore(buildScoreIndex([LYON_POST]), { ...r, url: 'https://nimbus.test/moved' }), LYON_POST)
})

test('evaluationsOf / latestEntryFor keep two cities apart', () => {
  const again = { ...LYON_POST, date: '2031-04-01', match: 8.4 }
  const history = [LYON_POST, PORTO_POST, again]
  assert.deepEqual(evaluationsOf(history, LYON_POST).map(e => e.date), ['2031-03-01', '2031-04-01'])
  assert.deepEqual(evaluationsOf(history, PORTO_POST), [PORTO_POST])
  const r = { company: 'nimbus robotics', role: 'data graduate' }
  assert.equal(latestEntryFor(history, { ...r, url: PORTO_POST.url }), PORTO_POST)
  assert.equal(latestEntryFor(history, r), again)
  assert.equal(latestEntryFor(history, { company: 'Contoso', role: 'x' }), null)
})
