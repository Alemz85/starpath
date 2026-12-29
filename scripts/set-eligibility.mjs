#!/usr/bin/env node
/**
 * set-eligibility.mjs — correct the eligibility of an evaluated listing after
 * learning something the posting left out. Changes the scouting.md row, the
 * latest score-history.tsv row and its report-summaries.tsv row together, with
 * the verdict and tier that follow. The new reason replaces the old ones.
 *
 *   node scripts/set-eligibility.mjs <num> red   --check start_date --reason "form asks for a March start"
 *   node scripts/set-eligibility.mjs <num> amber --check duration   --reason "recruiter: 14 months, maybe 12"
 *   node scripts/set-eligibility.mjs <num> green
 *
 * --check: start_date, duration, graduation, language, work_auth, other (default).
 * --url picks the posting when several share the name. --dry-run writes nothing.
 * The report file, if any, is not edited: the command says where it is.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataRootFor, repoRootFrom } from './lib/data-root.mjs'
import { lockPathFor, withLockSync } from './lib/dir-lock.mjs'
import { correctEligibility } from './lib/eligibility-correction.mjs'
import { writeFileAtomic } from './lib/write-file-atomic.mjs'

const argv = process.argv.slice(2)
const VALUE_FLAGS = ['--check', '--reason', '--url']
const flag = (n) => { const i = argv.indexOf(n); return i === -1 ? undefined : argv[i + 1] }
const [num, status, ...rest] = argv.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1]))
const unknown = argv.find((a, i) => a.startsWith('--') && a !== '--dry-run' && !VALUE_FLAGS.includes(a) && !VALUE_FLAGS.includes(argv[i - 1]))
if (!/^\d+$/.test(num ?? '') || !status || rest.length || unknown) {
  console.error('usage: node scripts/set-eligibility.mjs <num> <green|amber|red> [--check start_date] [--reason "…"] [--url <url>] [--dry-run]')
  process.exit(2)
}

const ROOT = process.env.CAREER_OPS_ROOT || dataRootFor(repoRootFrom(import.meta.url))
const FILES = { scouting: 'data/scouting.md', history: 'data/score-history.tsv', summaries: 'data/report-summaries.tsv' }
const path = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, join(ROOT, f)]))
const locked = (keys, fn) => (keys.length ? withLockSync(lockPathFor(path[keys[0]]), () => locked(keys.slice(1), fn), { label: 'set-eligibility' }) : fn())

try {
  const r = locked(Object.keys(FILES), () => {
    const text = Object.fromEntries(Object.entries(path).map(([k, p]) => [k, existsSync(p) ? readFileSync(p, 'utf-8') : '']))
    const out = correctEligibility(text, { num, status, reason: flag('--reason'), check: flag('--check'), url: flag('--url') })
    if (!argv.includes('--dry-run')) for (const k of Object.keys(FILES)) if (out.files[k] !== text[k]) writeFileAtomic(path[k], out.files[k])
    return out
  })
  const show = (x) => `${x.eligibility}, ${x.verdict} (${x.tier})${x.ease === null ? '' : `, Ease ${x.ease}`}`
  console.log(`${argv.includes('--dry-run') ? 'Would change' : 'Changed'} #${num} ${r.company}: ${r.role}\n  ${show(r.before)} → ${show(r.after)}`)
  if (r.report) console.log(`  The report still says the old status: ${r.report}`)
} catch (err) {
  console.error(`error: ${err.message}; nothing was changed`)
  process.exit(1)
}
