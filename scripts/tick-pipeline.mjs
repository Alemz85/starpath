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
import { parseScoutingRow } from './lib/scouting-core.mjs'
import { marksFromBatchState, scoredButPending, scoresByUrl, tickPipeline } from './lib/pipeline-ticks.mjs'

const args = process.argv.slice(2)
const KNOWN = new Set(['--batch', '--scored', '--dry-run', '--json'])
const unknown = args.find((a) => !KNOWN.has(a))
if (unknown || args.includes('--batch') === args.includes('--scored')) {
  if (unknown) console.error(`error: unknown argument "${unknown}"`)
  console.error('usage: node scripts/tick-pipeline.mjs --batch | --scored [--dry-run] [--json]')
  process.exit(2)
}

const ROOT = process.env.CAREER_OPS_ROOT || dataRootFor(repoRootFrom(import.meta.url))
const PIPELINE = join(ROOT, 'data/pipeline.md')
const read = (rel) => { const f = join(ROOT, rel); return existsSync(f) ? readFileSync(f, 'utf-8') : '' }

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
