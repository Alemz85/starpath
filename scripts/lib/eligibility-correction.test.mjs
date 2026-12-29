/** eligibility-correction.test.mjs — one correction, three files. Fictional data. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { correctEligibility } from './eligibility-correction.mjs'
import { HISTORY_COLUMNS } from './score-rows.mjs'
import { parseScoutingRow } from './scouting-core.mjs'

const hist = (o) => HISTORY_COLUMNS.map((c) => o[c] ?? '').join('\t')
const base = { date: '2031-02-01', company: 'Contoso', role: 'Data Intern', match: 8, ease: 6.5, priority: 7.21, eligibility: 'amber', verdict: 'stretch', tier: 'T2', url: 'https://jobs.example.com/1',
  eligibility_flags: 'start_date:amber:Start not stated;duration:amber:Length not stated' }
const files = (extra = []) => ({
  scouting: '# Scouting\n\n| 7 | 2031-02-01 | Contoso | Data Intern | 8 | 6.5 | T2 | amber: Start not stated; Length not stated | [7](reports/tier-2/x.md) | n/d | MONITOR | note |\n| 8 | 2031-02-01 | Fabrikam | Data Intern | 8 | 7 | T1 | green | — | n/d | READY |  |\n',
  history: [HISTORY_COLUMNS.join('\t'), hist({ ...base, date: '2031-01-01', ease: 5 }), hist(base), ...extra].join('\n') + '\n',
  summaries: '2031-02-01\tContoso\tData Intern\tAnalytics\tT2\t8\t6.5\tamber\tn/a\tstretch\n',
})
const last = (r) => Object.fromEntries(r.files.history.trim().split('\n')[2].split('\t').map((v, i) => [HISTORY_COLUMNS[i], v]))

test('red blocks the listing in all three files, and leaves the older score row alone', () => {
  const f = files()
  const r = correctEligibility(f, { num: 7, status: 'red', check: 'start_date', reason: 'form asks for a March start; full-time' })
  assert.equal(last(r).eligibility_flags, 'start_date:red:form asks for a March start full-time')
  assert.deepEqual([last(r).verdict, last(r).tier, last(r).priority], ['blocked', 'T4', ''], 'a blocked row has no priority')
  const row = parseScoutingRow(r.files.scouting.split('\n')[2])
  assert.deepEqual([row.eligibilityStatus, row.tier, row.hint, row.notes], ['red', 'T4', '', 'note'])
  assert.match(r.files.summaries, /\tT4\t8\t7.5\tred\tn\/a\tblocked/)
  assert.equal(r.files.history.split('\n')[1], f.history.split('\n')[1])
  assert.equal(r.files.scouting.split('\n')[3], f.scouting.split('\n')[3])
  assert.equal(r.report, 'reports/tier-2/x.md')
})

test('clearing the questions gives back the Ease they cost, and the verdict follows', () => {
  const r = correctEligibility(files(), { num: 7, status: 'green' })
  assert.deepEqual(r.after, { eligibility: 'green', ease: 7.5, verdict: 'go', tier: 'T1' })
  assert.equal(correctEligibility(files(), { num: 7, status: 'amber', reason: 'maybe' }).after.ease, 7)
})

test('refuses what it cannot do safely', () => {
  assert.throws(() => correctEligibility(files(), { num: 7, status: 'red' }), /needs a --reason/)
  assert.throws(() => correctEligibility(files(), { num: 9, status: 'green' }), /no #9/)
  const two = files([hist({ ...base, url: 'https://jobs.example.com/2' })])
  assert.throws(() => correctEligibility(two, { num: 7, status: 'green' }), /--url/)
  assert.equal(correctEligibility(two, { num: 7, status: 'green', url: base.url }).after.verdict, 'go')
  const blocked = { ...files(), history: [HISTORY_COLUMNS.join('\t'), hist({ ...base, match: '', ease: '', eligibility: 'red' })].join('\n') }
  assert.throws(() => correctEligibility(blocked, { num: 7, status: 'green' }), /re-evaluate/)
})

test('CLI: writes the files, --dry-run and a bad call do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'set-elig-'))
  try {
    mkdirSync(join(root, 'data'))
    const f = files()
    writeFileSync(join(root, 'data/scouting.md'), f.scouting)
    writeFileSync(join(root, 'data/score-history.tsv'), f.history)
    writeFileSync(join(root, 'data/report-summaries.tsv'), f.summaries)
    const run = (...a) => spawnSync('node', [fileURLToPath(new URL('../set-eligibility.mjs', import.meta.url)), ...a], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf-8' })
    const now = () => readFileSync(join(root, 'data/score-history.tsv'), 'utf-8')
    assert.match(run('7', 'green', '--dry-run').stdout, /Would change #7 Contoso/)
    assert.equal(run('7', 'red').status, 1)
    assert.equal(run('7').status, 2)
    assert.equal(now(), f.history)
    assert.match(run('7', 'red', '--check', 'start_date', '--reason', 'too early').stdout, /blocked \(T4\)[\s\S]*report still says/)
    assert.match(now(), /start_date:red:too early/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
