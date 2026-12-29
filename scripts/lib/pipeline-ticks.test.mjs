// pipeline-ticks.test.mjs — a listing the batch runner evaluated must not stay
// Pending (its workers can't write data/pipeline.md). Core and CLI; fixtures
// are fictional.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discardPending, marksFromBatchState, pendingId, pendingTitles, scoredButPending, scoresByUrl, tickPipeline } from './pipeline-ticks.mjs'
import { parsePendingEntries } from './triage-core.mjs'

const CLI = fileURLToPath(new URL('../tick-pipeline.mjs', import.meta.url))
const U = (n) => `https://jobs.example.com/listing/${n}`

const STATE = [
  'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries',
  `1\t${U(1)}\tcompleted\ta\tb\t041\t7.1\t-\t0`,
  `2\t${U(2)}\tcompleted\ta\tb\t042\tblocked\t-\t0`,
  `3\t${U(3)}\tskipped\ta\tb\t043\t-\tposting-closed\t0`,
  `4\t${U(4)}\tskipped\ta\tb\t044\t-\tduplicate\t0`,
  `5\t${U(5)}\tfailed\ta\tb\t045\t-\ttimeout\t1`,
  `6\t${U(6)}\tskipped\ta\tb\t046\t-\tneeds-browser-read\t0`,
  `7\t${U(7)}\tskipped\ta\tb\t047\t5.1\tbelow-min-score\t0`,
].join('\n')

const HISTORY = [
  'date\tarchetype\tmatch\tease\teligibility\tverdict\tcompany\trole\ttier\turl',
  `2026-04-01\tAnalyst\t5\t5\tgreen\tskip\tNimbus Robotics\tStrategy Analyst\tT4\t${U(1)}`,
  `2026-05-01\tAnalyst\t8\t6.5\tgreen\tstretch\tNimbus Robotics\tStrategy Analyst\tT2\t${U(1)}`,
  `2026-05-01\tAnalyst\t\t\tred\tblocked\tContoso\tOps Analyst\tT4\t${U(2)}`,
].join('\n') + '\n'

const PIPE = [
  '# Pipeline — Pending Evaluations', '', '## Pending', '',
  `- [ ] ${U(1)}?utm_source=board | Nimbus Robotics | Strategy Analyst | relevance 6.0 — fresh`,
  `- [ ] ${U(2)} | Contoso | Ops Analyst`,
  `- [ ] ${U(3)} | Fabrikam | Pricing Analyst`,
  `- [ ] ${U(4)} | Fabrikam | Supply Analyst`,
  `- [ ] ${U(5)} | Fabrikam | Buyer`,
  `- [ ] ${U(6)} | Fabrikam | Planner`,
  `- [ ] ${U(7)} | Fabrikam | Clerk`,
  `- [ ] ${U(99)} | Tailspin Toys | Data Analyst`,
  '', '## Filtered Out', `- [!] FILTERED | ${U(50)} | Fabrikam | Director | wrong seniority`, '',
].join('\n')

const DATE = '2026-05-02'

test('finished batch jobs close their pending lines; unfinished ones stay', () => {
  const r = tickPipeline(PIPE, marksFromBatchState(STATE), { scores: scoresByUrl(HISTORY), date: DATE })
  assert.deepEqual(parsePendingEntries(r.text).map((e) => e.url), [U(5), U(6), U(7), U(99)])
  assert.ok(r.text.includes(`- [x] #041 | ${U(1)}?utm_source=board | Nimbus Robotics | Strategy Analyst | M 8 · E 6.5 | T2 | stretch\n`), 'latest score, tracking param ignored')
  assert.ok(r.text.includes(`- [x] #042 | ${U(2)} | Contoso | Ops Analyst | Blocked | T4\n`))
  assert.ok(r.text.includes(`- [x] DUPE | ${U(4)} | Fabrikam | Supply Analyst | → already evaluated\n`))
  const filtered = r.text.slice(r.text.indexOf('## Filtered Out'))
  assert.match(filtered, /FILTERED \| https:\/\/jobs\.example\.com\/listing\/3 \| Fabrikam \| Pricing Analyst \| posting closed — found gone by the batch run \(2026-05-02\)/)
  assert.equal(r.ticked.length, 4)
})

test('running it twice changes nothing', () => {
  const opts = { scores: scoresByUrl(HISTORY), date: DATE }
  const once = tickPipeline(PIPE, marksFromBatchState(STATE), opts)
  const twice = tickPipeline(once.text, marksFromBatchState(STATE), opts)
  assert.equal(twice.text, once.text)
  assert.deepEqual(twice.ticked, [])
})

test('a number the tracker gives to another company is left out of the line', () => {
  const r = tickPipeline(PIPE, marksFromBatchState(STATE), { scores: scoresByUrl(HISTORY), hasNum: (n) => n !== 41, date: DATE })
  assert.ok(r.text.includes(`- [x] ${U(1)}?utm_source=board | Nimbus Robotics | Strategy Analyst | M 8 · E 6.5 | T2 | stretch\n`))
})

test('a job marked completed that wrote no score row keeps its line Pending', () => {
  const r = tickPipeline(PIPE, marksFromBatchState(STATE), { scores: new Map(), date: DATE })
  const pending = parsePendingEntries(r.text).map((e) => e.url)
  assert.ok(pending.includes(`${U(1)}?utm_source=board`) && pending.includes(U(2)))
  assert.ok(!pending.includes(U(4)), 'a duplicate needs no row')
})

test('scoredButPending finds evaluated lines, not ones put back with a saved JD', () => {
  const scores = scoresByUrl(HISTORY)
  assert.deepEqual(scoredButPending(PIPE, scores), [`${U(1)}?utm_source=board`, U(2)])
  const requeued = `## Pending\n- [ ] ${U(1)} | Nimbus Robotics | Strategy Analyst | JD saved: jds/nimbus.md (browser read 2026-05-02)\n`
  assert.deepEqual(scoredButPending(requeued, scores), [])
})

test('CLI: --dry-run writes nothing, --batch ticks, the tracker decides the number', () => {
  const root = mkdtempSync(join(tmpdir(), 'starpath-tick-'))
  try {
    mkdirSync(join(root, 'data')); mkdirSync(join(root, 'batch'))
    writeFileSync(join(root, 'data/pipeline.md'), PIPE)
    writeFileSync(join(root, 'data/score-history.tsv'), HISTORY)
    writeFileSync(join(root, 'batch/batch-state.tsv'), STATE)
    writeFileSync(join(root, 'data/scouting.md'), [
      '| 41 | 2026-05-01 | Nimbus Robotics | Strategy Analyst | 8 | 6.5 | T2 | green | — | — | — | |',
      '| 42 | 2026-05-01 | Lumen Freight | Analyst | — | — | T4 | red: x | — | — | — | |',
    ].join('\n'))
    const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf-8' })
    const pipeline = () => readFileSync(join(root, 'data/pipeline.md'), 'utf-8')
    assert.match(run('--batch', '--dry-run').stdout, /Would tick 4 evaluated lines/)
    assert.equal(pipeline(), PIPE)
    assert.match(run('--batch').stdout, /Ticked 4 evaluated lines/)
    assert.match(pipeline(), /- \[x\] #041 \| /)
    assert.match(pipeline(), /- \[x\] https:\/\/jobs\.example\.com\/listing\/2 \| Contoso/, '#042 belongs to another company')
    assert.equal(JSON.parse(run('--scored', '--json').stdout).length, 0)
    assert.equal(run().status, 2)
    assert.equal(run('--batch', '--scored').status, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the batch runner ticks the pipeline after its merges, before the health check', () => {
  const sh = readFileSync(fileURLToPath(new URL('../../batch/batch-runner.sh', import.meta.url)), 'utf-8')
  const at = ['scripts/merge-scouting.mjs"', 'scripts/tick-pipeline.mjs" --batch', 'scripts/verify-pipeline.mjs"'].map((s) => sh.indexOf(s))
  assert.ok(at.every((i) => i > 0) && at[0] < at[1] && at[1] < at[2], String(at))
})

test('title pass: one line per pending listing, and discards move in one call', () => {
  const titles = pendingTitles(PIPE, (url) => (url === U(3) ? 'Lyon' : ''))
  assert.ok(titles.includes(`${pendingId(U(3))} | Fabrikam | Pricing Analyst | Lyon`))
  const before = parsePendingEntries(PIPE).length
  const { text, discarded } = discardPending(PIPE, { 'another profession': [pendingId(U(2)), pendingId(U(3))] }, { date: '2026-05-02' })
  assert.equal(discarded.length, 2)
  assert.equal(parsePendingEntries(text).length, before - 2)
  assert.ok(text.slice(text.indexOf('## Filtered Out')).includes(`- [!] FILTERED | ${U(3)} | Fabrikam | Pricing Analyst | another profession, by title (2026-05-02)`))
})

test('title pass: an unknown id or one with two reasons changes nothing', () => {
  const date = '2026-05-02'
  assert.throws(() => discardPending(PIPE, { a: ['ffffff'] }, { date }), /not pending/)
  assert.throws(() => discardPending(PIPE, { a: [pendingId(U(2))], b: [pendingId(U(2))] }, { date }), /two reasons/)
  assert.throws(() => discardPending(PIPE, [pendingId(U(2))], { date }), /expected/)
})

test('title pass CLI: --titles lists, --discard writes, a bad file leaves the inbox as it was', () => {
  const root = mkdtempSync(join(tmpdir(), 'title-pass-'))
  try {
    mkdirSync(join(root, 'data'))
    const file = join(root, 'data/pipeline.md')
    writeFileSync(file, PIPE)
    const run = (...a) => spawnSync('node', [CLI, ...a], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf-8' })
    assert.ok(run('--titles').stdout.includes(`${pendingId(U(2))} | Contoso | Ops Analyst`))
    const list = join(root, 'd.json')
    writeFileSync(list, JSON.stringify({ senior: ['nope'] }))
    assert.equal(run('--discard', list).status, 1)
    assert.equal(readFileSync(file, 'utf-8'), PIPE)
    writeFileSync(list, JSON.stringify({ senior: [pendingId(U(2))] }))
    assert.equal(run('--discard', list, '--dry-run').status, 0)
    assert.equal(readFileSync(file, 'utf-8'), PIPE)
    assert.match(run('--discard', list).stdout, /Moved 1 listing/)
    assert.match(readFileSync(file, 'utf-8'), /FILTERED \| .*Contoso \| Ops Analyst \| senior, by title/)
    assert.equal(run('--discard').status, 2)
    assert.equal(run('--titles', '--batch').status, 2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
