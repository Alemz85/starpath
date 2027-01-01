// Tests for evalSpawn.ts — the compact-bundle eval spawn path
// (token-cost lever 3: stop loading CLAUDE.md + modes/* on every eval).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  BUNDLE_STEPS,
  COMPACT_EVAL_BUNDLE,
  claudeEvalArgs,
  pickPromptFile,
  scoreOnlyEvalPrompt,
  inboxEvalPrompt,
  filterAllPrompt,
  runBatchId,
  top5ReportsPrompt,
} from './evalSpawn'
import { NON_INTERACTIVE_SUFFIX, WORKER_FLAG } from './spawnFormat'

// ─── claudeEvalArgs ──────────────────────────────────────────────────────────

test('claudeEvalArgs loads the compact bundle as an appended system prompt', () => {
  const args = claudeEvalArgs('do the thing', 'sonnet')
  const i = args.indexOf('--append-system-prompt-file')
  assert.ok(i >= 0, 'has --append-system-prompt-file')
  assert.equal(args[i + 1], COMPACT_EVAL_BUNDLE)
  assert.equal(COMPACT_EVAL_BUNDLE, 'batch/batch-prompt.md')
})

test('claudeEvalArgs keeps the non-interactive flag set from claudeArgs', () => {
  const args = claudeEvalArgs('task', 'opus')
  assert.deepEqual(args.slice(0, 2), [WORKER_FLAG, 'eval-app'])
  assert.ok(!args.some(a => a.includes('skip-permissions')))
  assert.ok(args.includes('stream-json'))
  assert.ok(args.includes('--verbose'))
  assert.deepEqual(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2), ['--model', 'opus'])
  assert.equal(args[args.length - 1], 'task' + NON_INTERACTIVE_SUFFIX)
  assert.equal(args[args.length - 2], '-p')
})

test('claudeEvalArgs passes a resolved bundle (private override) when given one', () => {
  const file = '/tmp/fixture-repo/private/overrides/batch/batch-prompt.md'
  const args = claudeEvalArgs('task', 'sonnet', file)
  assert.equal(args[args.indexOf('--append-system-prompt-file') + 1], file)
})

test('pickPromptFile falls back to the repo default on anything unusable', () => {
  assert.equal(pickPromptFile('/abs/batch-prompt.md', COMPACT_EVAL_BUNDLE), '/abs/batch-prompt.md')
  assert.equal(pickPromptFile(null, COMPACT_EVAL_BUNDLE), COMPACT_EVAL_BUNDLE)
  assert.equal(pickPromptFile('', COMPACT_EVAL_BUNDLE), COMPACT_EVAL_BUNDLE)
  assert.equal(pickPromptFile({ path: 'x' }, COMPACT_EVAL_BUNDLE), COMPACT_EVAL_BUNDLE)
})

test('claudeEvalArgs omits --model when none is given', () => {
  const args = claudeEvalArgs('task')
  assert.ok(!args.includes('--model'))
})

// ─── Prompt builders ─────────────────────────────────────────────────────────

const ALL_PROMPTS = () => [
  ['scoreOnly', scoreOnlyEvalPrompt('https://x.example/job/1', { today: '2026-07-01' })],
  ['inbox', inboxEvalPrompt('https://x.example/job/1', '2026-07-01')],
  ['filterAll', filterAllPrompt('2026-07-01')],
  ['top5', top5ReportsPrompt('2026-07-01')],
] as const

test('no eval prompt routes through the /career-ops slash command or loads mode files', () => {
  for (const [name, p] of ALL_PROMPTS()) {
    assert.ok(!p.includes('/career-ops'), `${name} must not invoke the skill router`)
    assert.ok(!p.includes('modes/'), `${name} must not reference modes/* files`)
    assert.ok(!p.includes('CLAUDE.md'), `${name} must not reference CLAUDE.md`)
  }
})

test('every eval prompt supplies the unresolved-placeholder values (date + batch id)', () => {
  for (const [name, p] of ALL_PROMPTS()) {
    assert.ok(p.includes('Date: 2026-07-01'), `${name} states the date`)
    assert.ok(/Batch ID: [a-z0-9-]+/.test(p), `${name} states a batch id`)
  }
})

test('every eval prompt merges scouting TSVs instead of editing scouting.md directly', () => {
  for (const [name, p] of ALL_PROMPTS()) {
    assert.ok(p.includes('merge-scouting.mjs'), `${name} runs the merge`)
    assert.ok(p.includes('never edit data/scouting.md'), `${name} forbids direct edits`)
  }
})

test('every eval prompt claims its row numbers instead of reading the tracker max', () => {
  for (const [name, p] of ALL_PROMPTS()) {
    assert.ok(p.includes('node scripts/reserve-report-num.mjs'), `${name} reserves {num}`)
    assert.ok(p.includes('never derive {num} from data/scouting.md'), `${name} forbids max+1`)
  }
})

test('score-only paths skip the report step; top5 writes exactly the deep-report exception', () => {
  for (const [name, p] of [ALL_PROMPTS()[0], ALL_PROMPTS()[1], ALL_PROMPTS()[2]]) {
    assert.ok(p.includes('NO report file'), `${name} skips the report step`)
  }
  const top5 = top5ReportsPrompt('2026-07-01')
  assert.ok(top5.includes('5 highest-Priority survivors'))
  assert.ok(top5.includes('never a Blocked listing'))
  assert.ok(!/Overall/.test(top5))
  assert.ok(top5.includes('reports/tier-{N}/{Company} - {Role}.md'))
})

test('gated prompts carry the relevance gate with the corrected borderline rule', () => {
  for (const p of [inboxEvalPrompt('https://x.example/j', '2026-07-01'), filterAllPrompt('2026-07-01'), top5ReportsPrompt('2026-07-01')]) {
    assert.ok(p.includes('Borderline = DISCARD'), 'when in doubt, the listing is out (modes/pipeline.md § 2c)')
    assert.ok(p.includes('[!] FILTERED | URL | Company | Role | reason'), 'auditable Filtered Out trail')
    assert.ok(p.includes('result, not a target'), 'no survivor-quota pressure')
  }
})

test('the whole-inbox prompts discard on title first, in one command, and score everything left', () => {
  for (const p of [filterAllPrompt('2026-07-01'), top5ReportsPrompt('2026-07-01')]) {
    assert.ok(p.indexOf('tick-pipeline.mjs --titles') < p.indexOf('relevance gate BEFORE scoring'))
    assert.ok(p.includes('tick-pipeline.mjs --discard') && p.includes('before opening ANY posting') && p.includes('there is no cap'))
  }
})

test('single-URL prompts embed the URL', () => {
  const url = 'https://boards.example.com/acme/analyst-42'
  assert.ok(scoreOnlyEvalPrompt(url, { today: '2026-07-01' }).includes(url))
  assert.ok(inboxEvalPrompt(url, '2026-07-01').includes(url))
})

test('prompts contain no hardcoded user data (system-layer hygiene)', () => {
  // The gate criteria must be generic; user specifics flow from user/* files
  // referenced by path, never inlined.
  for (const [name, p] of ALL_PROMPTS()) {
    assert.ok(p.includes('user/_profile.md') || p.includes('system prompt'), `${name} defers to user files / the bundle`)
    // A broad sample of school / city / nationality words — none belongs in a
    // generic task prompt, whoever the user is.
    assert.ok(!/\b(INSEAD|HEC|Bocconi|Esade|CEMS|LBS|Barcelona|Madrid|Milan|Paris|London|Copenhagen|Berlin|Italian|Spanish|French|German)\b/.test(p), `${name} carries no user-specific facts`)
  }
})

test('triage prompts route eligibility walls through the gate, never a silent discard', () => {
  for (const p of [inboxEvalPrompt('https://x.example/j', '2026-07-01'), filterAllPrompt('2026-07-01')]) {
    assert.ok(p.includes('--eligibility-only'))
    assert.ok(p.includes('logged as Blocked with its reason'))
    assert.ok(!/Ease of Entry|Overall/.test(p))
  }
})

test('the whole-pipeline prompts park an unreadable posting for a browser read, and keep the week-long skip for old notes', () => {
  for (const p of [filterAllPrompt('2026-07-01'), top5ReportsPrompt('2026-07-01')]) {
    assert.ok(p.includes("node scripts/browser-read.mjs park --url '<url>'"), 'parks it out of Pending, URL single-quoted')
    assert.ok(p.includes('never try to get around'), 'no bot-protection workarounds')
    assert.ok(!p.includes('appended to its line'), 'no new NOT EVALUATED notes')
    assert.ok(p.includes('older NOT EVALUATED note dated within the last 7 days, without fetching it'), 'old notes still wait a week')
    assert.ok(p.includes('`JD saved: <path>`') && p.includes('instead of fetching the URL'), 'a saved JD is read, not fetched')
    assert.ok(p.includes('never guess a score'))
    assert.ok(p.includes('single `node scripts/append-score-rows.mjs --input` call'), 'one append for the whole run')
    assert.ok(p.includes('ONE ' + '`batch/scouting-additions/<batch id>.tsv`'), 'one scouting file for the whole run')
  }
  assert.ok(!scoreOnlyEvalPrompt('https://x.example/1', { today: '2026-07-01' }).includes('NOT EVALUATED'), 'a single pasted URL is always tried')
  assert.ok(inboxEvalPrompt('https://x.example/1', '2026-07-01').includes('browser-read.mjs park'), 'inbox Evaluate parks instead of marking it done')
})

test('every eval prompt can claim several row numbers in one call', () => {
  for (const [name, p] of ALL_PROMPTS()) assert.ok(p.includes('reserve-report-num.mjs --count <N>'), name)
})

test('every app eval run gets its own batch id, so runs never share scratch file names', () => {
  assert.equal(runBatchId('pipeline-filter', new Date('2026-10-21T13:54:02.123Z')), 'pipeline-filter-20261021-135402')
  for (const [name, p] of ALL_PROMPTS()) assert.ok(/Batch ID: [a-z0-9-]+-\d{8}-\d{6}\./.test(p), `${name} has a per-run batch id`)
})

test('the relevance gate tells a red listing the profile scores through to get its Match/Ease', () => {
  const p = filterAllPrompt('2026-07-01')
  assert.ok(p.includes('when the gate says `scored: true`'))
  assert.ok(!p.includes('as Blocked, with its reason and no Match/Ease'), 'the old unconditional wording is gone')
})

test('a start date never discards a listing, not even as a stated red flag, a second reason or a title', () => {
  for (const p of [inboxEvalPrompt('https://x.example/j', '2026-07-01'), filterAllPrompt('2026-07-01'), top5ReportsPrompt('2026-07-01')]) {
    assert.ok(p.includes('unless that flag is about one of the walls'))
    assert.ok(p.includes('never let one tip a borderline listing out'))
  }
  for (const p of [filterAllPrompt('2026-07-01'), top5ReportsPrompt('2026-07-01')]) {
    assert.ok(p.includes('a start date or year in the title is never a reason to discard'))
  }
  const mode = (name: string) => readFileSync(fileURLToPath(new URL(`../../../modes/${name}.md`, import.meta.url)), 'utf8')
  assert.match(mode('scan'), /The scan never judges eligibility or fit/)
  assert.match(mode('pipeline'), /even when the user's own files list the wall as a red flag/)
})

const BUNDLE = readFileSync(fileURLToPath(new URL('../../../batch/batch-prompt.md', import.meta.url)), 'utf8')

test('prompts name bundle steps by title, never by number, and each title exists in the bundle', () => {
  for (const [name, p] of ALL_PROMPTS()) assert.ok(!/\bStep \d/.test(p), `${name} names no step number`)
  assert.match(BUNDLE, new RegExp(`^### Step \\d+ — ${BUNDLE_STEPS.report}$`, 'm'))
  assert.match(BUNDLE, new RegExp(`^### Step \\d+ — ${BUNDLE_STEPS.writes}\\b`, 'm'))
  assert.match(BUNDLE, new RegExp(`\\*\\*${BUNDLE_STEPS.duplicate}\\.\\*\\*`))
  assert.ok(ALL_PROMPTS()[0][1].includes('score-listing.mjs computation'), 'score-only still computes the score')
})

test('the triage prompts skip only real duplicates: same posting in 6 months, same role and city in 30 days', () => {
  for (const p of [inboxEvalPrompt('https://x.example/j', '2026-07-01'), filterAllPrompt('2026-07-01'), top5ReportsPrompt('2026-07-01')]) {
    assert.ok(p.includes('the same posting scored less than 6 months ago'))
    assert.ok(p.includes('same company + role + city scored less than 30 days ago'))
    assert.ok(!p.includes('dedup against data/dedup-index.tsv'))
  }
})

test('a requested re-evaluation says so in the words the bundle looks for; a new listing does not', () => {
  const asked = scoreOnlyEvalPrompt('https://x.example/1', { today: '2026-07-01', reevaluate: true })
  assert.match(asked, /Notes: Re-evaluation requested/)
  assert.match(BUNDLE, /when this job's notes ask for a re-evaluation, score it anyway/)
  assert.ok(!/re-evaluation/i.test(scoreOnlyEvalPrompt('https://x.example/1', { today: '2026-07-01' })))
})
