/** score-correction.test.mjs — one corrected dimension, every file. Fictional data. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { correctReport, correctScore, parseChanges } from './score-correction.mjs'
import { HISTORY_COLUMNS } from './score-rows.mjs'
import { parseScoutingRow } from './scouting-core.mjs'

const hist = (o) => HISTORY_COLUMNS.map((c) => o[c] ?? '').join('\t')
const URL1 = 'https://jobs.example.com/1'
// Match: motivators 8,8,8,8 = 8, city 8 → +0.25. Ease: 9,9,8 → 8.69, one amber → 8.19.
const base = {
  date: '2031-02-01', company: 'Contoso', role: 'Data Analyst', employment_type: 'permanent', url: URL1,
  growth_mobility: 8, optionality_exit: 8, brand_value: 8, role_content: 8, best_cities: 8, salary_adj_city: 6, work_life_balance: 7,
  skills_match: 9, experience_bar: 9, competition: 8,
  match: 8.25, ease: 8.19, priority: 8.22, eligibility: 'amber', eligibility_flags: 'start_date:amber:Start not stated', verdict: 'go', tier: 'T1',
}
const files = (over = {}, extra = []) => ({
  scouting: `# Scouting\n\n| 7 | 2031-02-01 | Contoso | Data Analyst | ${over.match ?? 8.25} | 8.19 | T1 | amber: Start not stated | [7](reports/tier-1/Contoso - Data Analyst.md) | n/d | READY | first note |\n| 8 | 2031-02-01 | Fabrikam | Data Analyst | 8 | 7 | T1 | green | — | n/d | READY |  |\n`,
  history: [HISTORY_COLUMNS.join('\t'), hist({ ...base, date: '2031-01-01', competition: 9 }), hist({ ...base, ...over }), ...extra].join('\n') + '\n',
  summaries: '2031-02-01\tContoso\tData Analyst\tAnalytics\tT1\t8.25\t8.19\tamber\tn/a\tgo\n',
})
const last = (r) => Object.fromEntries(r.files.history.trim().split('\n')[2].split('\t').map((v, i) => [HISTORY_COLUMNS[i], v]))
const fix = (changes, o = {}) => ({ num: 7, changes, reason: 'locals arrive with | years of student jobs', date: '2031-02-03', ...o })

test('a lower dimension lowers its total, and the verdict follows in all three files', () => {
  const f = files()
  const r = correctScore(f, fix({ experience_bar: 6, competition: 4 }))
  assert.deepEqual([r.before.ease, r.before.verdict], [8.19, 'go'])
  assert.deepEqual(r.after, { match: 8.25, ease: 5.62, verdict: 'stretch', tier: 'T2' })
  assert.equal(r.rulesMoved, false)
  assert.deepEqual([last(r).experience_bar, last(r).competition, last(r).ease, last(r).verdict, last(r).tier], ['6', '4', '5.62', 'stretch', 'T2'])
  const row = parseScoutingRow(r.files.scouting.split('\n')[2])
  assert.deepEqual([row.match, row.ease, row.tier, row.hint], ['8.25', '5.62', 'T2', 'MONITOR'])
  assert.equal(row.notes, 'first note · Corrected 2031-02-03: Experience bar 9→6, Competition 8→4 (locals arrive with years of student jobs)')
  assert.match(r.files.summaries, /\tT2\t8.25\t5.62\tamber\tn\/a\tstretch/)
  assert.equal(r.files.history.split('\n')[1], f.history.split('\n')[1], 'the older evaluation stays as it was')
  assert.equal(r.files.scouting.split('\n')[3], f.scouting.split('\n')[3])
})

test('it works upwards, on Match alone, with the profile\'s own rules', () => {
  const r = correctScore(files(), fix({ role_content: 10 }))
  assert.deepEqual([r.after.match, r.after.ease], [8.75, 8.19])
  const weighted = correctScore(files(), fix({ role_content: 10 }), { scoring: { match_weights: { role_content: 3 } } })
  assert.equal(weighted.after.match, 9.25)
  assert.equal(correctScore(files(), fix({ role_content: 5 }), { calibration: { dream_companies: [{ name: 'Contoso' }] } }).after.match, 8, 'dream floor')
})

test('an internship keeps its pay policy, whatever the contract type says', () => {
  const pay = { salary_adj_city: 1 }
  assert.equal(correctScore(files({ ...pay, employment_type: 'internship' }), fix({ role_content: 10 })).after.match, 8.75)
  assert.equal(correctScore(files({ ...pay, employment_type: 'fixed_term' }), fix({ role_content: 10 })).after.match, 8.75, 'scored as an internship')
  assert.equal(correctScore(files({ ...pay, employment_type: 'permanent', match: 5 }), fix({ role_content: 10 })).after.match, 5, 'the salary veto still holds')
})

test('a blocked listing stays blocked; a total from older rules says so', () => {
  const red = correctScore(files({ eligibility: 'red', verdict: 'blocked', tier: 'T4', priority: '', eligibility_flags: 'language:red:x', ease: 8.69 }), fix({ competition: 4 }))
  assert.deepEqual([red.after.verdict, last(red).priority], ['blocked', ''])
  assert.equal(correctScore(files({ match: 7.1 }), fix({ role_content: 9 })).rulesMoved, true)
})

test('refuses what it cannot do safely', () => {
  assert.throws(() => correctScore(files(), fix({ competition: 4 }, { reason: ' ' })), /--reason/)
  assert.throws(() => correctScore(files(), fix({ competition: 8 })), /nothing to change/)
  assert.throws(() => correctScore(files(), fix({ competition: 4 }, { num: 9 })), /no #9/)
  assert.throws(() => correctScore(files({ match: '', ease: '' }), fix({ competition: 4 })), /re-evaluate/)
  const twin = (o) => files({}, [hist({ ...base, url: 'https://jobs.example.com/2', ...o })])
  assert.throws(() => correctScore(twin({}), fix({ competition: 4 })), /--url/)
  assert.equal(correctScore(twin({ ease: 6 }), fix({ competition: 4 })).url, URL1, 'the posting whose scores the row shows')
  assert.throws(() => parseChanges(['salary_adj_city=5']), /unknown dimension/)
  for (const v of ['0', '11', '6.5', 'high']) assert.throws(() => parseChanges([`competition=${v}`]), /whole number/)
})

const REPORT = `# Scouting: Contoso — Data Analyst

**Match:** 8.25/10 · **Ease:** 8.19/10
**Verdict:** Strong fit — apply
**Tier:** T1
**URL:** ${URL1}

| Dimension | Score | Reasoning |
|---|---|---|
| Role content (match) | 8/10 | Good work |
| **Match (rollup)** | **8.25/10** | Fine |
| Competition (ease) | 8 | Few apply |
| **Ease (rollup)** | **8.19** | Easy |

Salary math: 1 + 1
`

test('the report shows the new numbers and says why, above its last line', () => {
  const r = correctScore(files(), fix({ competition: 2 }))
  const out = correctReport(REPORT, r)
  assert.match(out, /\*\*Match:\*\* 8.25\/10 · \*\*Ease:\*\* 5.23\/10\n\*\*Verdict:\*\* Competitive — prepare first\n\*\*Tier:\*\* T2/)
  assert.match(out, /\| Competition \(ease\) \| 2 \| Few apply \|\n\| \*\*Ease \(rollup\)\*\* \| \*\*5.23\*\* \|/)
  assert.match(out, /## Score corrections\n\n- 2031-02-03: Competition 8 → 2\. Ease 8.19 → 5.23, Strong fit → Competitive\. locals.*\n\nSalary math: 1 \+ 1\n$/)
  assert.equal(correctReport(out, r).match(/## Score corrections/g).length, 1)
})

test('CLI: carries a correction into the report, its links and the application', () => {
  const root = mkdtempSync(join(tmpdir(), 'adjust-score-'))
  try {
    for (const d of ['data', 'user', 'reports/tier-1', 'reports/tier-2']) mkdirSync(join(root, d), { recursive: true })
    const f = files()
    writeFileSync(join(root, 'data/scouting.md'), f.scouting)
    writeFileSync(join(root, 'data/score-history.tsv'), f.history)
    writeFileSync(join(root, 'data/report-summaries.tsv'), f.summaries)
    writeFileSync(join(root, 'reports/tier-1/Contoso - Data Analyst.md'), REPORT)
    writeFileSync(join(root, 'data/applications.md'), '| # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |\n|---|---|---|---|---|---|---|---|---|---|\n| 3 | 2031-02-02 | Contoso | Data Analyst | M8.3 E8.2 | Evaluated | ❌ | n/d | [3](reports/tier-1/Contoso%20-%20Data%20Analyst.md) |  |\n')
    const run = (...a) => spawnSync('node', [fileURLToPath(new URL('../adjust-score.mjs', import.meta.url)), ...a], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf-8' })
    const now = (p) => readFileSync(join(root, p), 'utf-8')

    assert.match(run('show', '7').stdout, /Match 8.25, Ease 8.19, Strong fit \(T1\)[\s\S]*competition +8/)
    assert.equal(run('7').status, 2)
    assert.equal(run('7', '--set', 'competition=2').status, 1)
    assert.match(run('7', '--set', 'competition=2', '--reason', 'crowded', '--dry-run').stdout, /Would correct #7/)
    assert.equal(now('data/score-history.tsv'), f.history)
    assert.equal(now('data/scouting.md'), f.scouting)

    const r = run('7', '--set', 'competition=2', '--reason', 'crowded')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /Report: reports\/tier-2\/Contoso - Data Analyst.md\n  Application #3: M8.3 E8.2 → /)
    assert.equal(existsSync(join(root, 'reports/tier-1/Contoso - Data Analyst.md')), false)
    assert.match(now('reports/tier-2/Contoso - Data Analyst.md'), /Score corrections/)
    assert.match(now('data/scouting.md'), /\[7\]\(reports\/tier-2\/Contoso - Data Analyst.md\)/)
    assert.match(now('data/applications.md'), /\| M8.\d+ E5.\d+ \| Evaluated .*reports\/tier-2\/Contoso%20-%20Data%20Analyst.md/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
