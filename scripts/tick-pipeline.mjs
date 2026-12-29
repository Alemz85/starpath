#!/usr/bin/env node
/**
 * tick-pipeline.mjs — tick the Pending lines of data/pipeline.md whose listing
 * was already evaluated, so the next run doesn't take them for new ones.
 *
 *   node scripts/tick-pipeline.mjs --batch  [--dry-run] [--json]
 *     What batch/batch-state.tsv says is finished: completed → `[x]` with its
 *     number and scores, duplicate → `[x] DUPE`, posting closed → Filtered Out.
 *     batch/batch-runner.sh runs this after its merges.
 *   node scripts/tick-pipeline.mjs --scored [--dry-run] [--json]
 *     Any Pending URL that has a row in data/score-history.tsv. The repair for
 *     the "already evaluated but still pending" warning of verify-pipeline.mjs.
 *   node scripts/tick-pipeline.mjs --titles
 *     The Pending inbox, one short line each: id | company | title | place.
 *   node scripts/tick-pipeline.mjs --discard <file.json> [--dry-run]
 *     Moves the listings the file names to Filtered Out in one go:
 *     { "<reason>": ["<id>", …] }, ids from --titles. An unknown id changes nothing.
 *
 * Changes no score and no status. Takes the pipeline file's lock and writes
 * atomically. Pure logic: scripts/lib/pipeline-ticks.mjs.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataRootFor, repoRootFrom } from './lib/data-root.mjs'
import { lockPathFor, withLockSync } from './lib/dir-lock.mjs'
import { writeFileAtomic } from './lib/write-file-atomic.mjs'
import { companyKey } from './lib/tracker-core.mjs'
import { todayLocal } from './lib/status-ledger.mjs'
import { parseScoutingRow } from './lib/scouting-core.mjs'
import { discardPending, marksFromBatchState, pendingTitles, scoredButPending, scoresByUrl, tickPipeline } from './lib/pipeline-ticks.mjs'

const args = process.argv.slice(2)
const KNOWN = new Set(['--batch', '--scored', '--titles', '--discard', '--dry-run', '--json'])
const at = args.indexOf('--discard')
const discardFile = at >= 0 ? args.splice(at + 1, 1)[0] : null
const unknown = args.find((a) => !KNOWN.has(a))
if (unknown || args.filter((a) => ['--batch', '--scored', '--titles', '--discard'].includes(a)).length !== 1 || (at >= 0 && (!discardFile || discardFile.startsWith('--')))) {
  if (unknown) console.error(`error: unknown argument "${unknown}"`)
  console.error('usage: node scripts/tick-pipeline.mjs --batch | --scored [--dry-run] [--json]\n       node scripts/tick-pipeline.mjs --titles | --discard <file.json> [--dry-run]')
  process.exit(2)
}

const ROOT = process.env.CAREER_OPS_ROOT || dataRootFor(repoRootFrom(import.meta.url))
const PIPELINE = join(ROOT, 'data/pipeline.md')
const read = (rel) => { const f = join(ROOT, rel); return existsSync(f) ? readFileSync(f, 'utf-8') : '' }

if (args.includes('--titles')) {
  const place = new Map(read('data/scan-history.tsv').split('\n').map((l) => l.split('\t')).map((c) => [c[0], c[5]]))
  for (const line of pendingTitles(read('data/pipeline.md'), (url) => place.get(url) ?? '')) console.log(line)
  process.exit(0)
}
if (discardFile) {
  try {
    const groups = JSON.parse(readFileSync(discardFile, 'utf-8'))
    const date = todayLocal()
    const dry = args.includes('--dry-run')
    const n = withLockSync(lockPathFor(PIPELINE), () => {
      const r = discardPending(readFileSync(PIPELINE, 'utf-8'), groups, { date })
      if (!dry && r.discarded.length) writeFileAtomic(PIPELINE, r.text)
      return r.discarded.length
    }, { label: 'tick-pipeline' })
    console.log(`${dry ? 'Would move' : 'Moved'} ${n} listing${n === 1 ? '' : 's'} to Filtered Out`)
    process.exit(0)
  } catch (err) {
    console.error(`error: ${err.message}; nothing was changed`)
    process.exit(1)
  }
}

const scores = scoresByUrl(read('data/score-history.tsv'))
const trackerRows = new Map()
for (const line of read('data/scouting.md').split('\n')) {
  const row = parseScoutingRow(line)
  if (row) trackerRows.set(Number(row.num), companyKey(row.company))
}
const options = {
  scores,
  hasNum: (num, company) => trackerRows.get(num) === companyKey(company),
  date: new Date().toISOString().slice(0, 10),
}

function plan(text) {
  const marks = args.includes('--batch')
    ? marksFromBatchState(read('batch/batch-state.tsv'))
    : scoredButPending(text, scores).map((url) => ({ url, kind: 'evaluated' }))
  return tickPipeline(text, marks, options)
}

let ticked = []
if (existsSync(PIPELINE)) {
  if (args.includes('--dry-run')) ticked = plan(readFileSync(PIPELINE, 'utf-8')).ticked
  else {
    withLockSync(lockPathFor(PIPELINE), () => {
      const r = plan(readFileSync(PIPELINE, 'utf-8'))
      ticked = r.ticked
      if (ticked.length) writeFileAtomic(PIPELINE, r.text)
    }, { label: 'tick-pipeline' })
  }
}

if (args.includes('--json')) console.log(JSON.stringify(ticked))
else {
  for (const t of ticked) console.log(`  ${t.line}`)
  console.log(`${args.includes('--dry-run') ? 'Would tick' : 'Ticked'} ${ticked.length} evaluated line${ticked.length === 1 ? '' : 's'} in data/pipeline.md`)
}
