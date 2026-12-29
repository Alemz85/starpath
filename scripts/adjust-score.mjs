#!/usr/bin/env node
/**
 * adjust-score.mjs — correct a score that doesn't hold up, everywhere at once.
 *
 *   node scripts/adjust-score.mjs show <num>
 *   node scripts/adjust-score.mjs <num> --set competition=5 [--set skills_match=7] --reason "local applicants have years of student jobs"
 *
 * You change a judged dimension (whole number, 1–10; `show` lists them), never
 * the total. Match, Ease, the verdict and the tier follow, in the scouting.md
 * row (with the reason in its Notes), the latest score-history.tsv row, its
 * report-summaries.tsv row, the report file (moved when the tier changes) and
 * the application, if there is one. The next evaluation starts from the
 * corrected dimensions.
 *
 * --url picks the posting when several share the name. --dry-run writes nothing.
 * For a fact that decides whether the candidate can take the job at all (start
 * date, language, degree), use set-eligibility.mjs instead.
 */

import { existsSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { calibrationOf } from './lib/calibration.mjs'
import { dataRootFor, repoRootFrom } from './lib/data-root.mjs'
import { lockPathFor, withLockSync } from './lib/dir-lock.mjs'
import { postingKey } from './lib/evaluated-before.mjs'
import { DIM_LABELS } from './lib/explain-score.mjs'
import { identityReader } from './lib/listing-identity-io.mjs'
import { normalizeReportPath, reportLinkTarget } from './lib/report-link.mjs'
import { VERDICT_LABELS } from './lib/score-bands.mjs'
import { correctReport, correctScore, describeListing, parseChanges } from './lib/score-correction.mjs'
import { refreshApplicationRows } from './lib/tracker-core.mjs'
import { writeFileAtomic } from './lib/write-file-atomic.mjs'

const USAGE = 'usage: node scripts/adjust-score.mjs show <num>\n       node scripts/adjust-score.mjs <num> --set <dimension>=<1-10> [--set …] --reason "…" [--url <url>] [--dry-run]'
const usage = () => { console.error(USAGE); process.exit(2) }

const opts = { set: [] }
const words = []
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]
  if (a === '--dry-run') opts.dry = true
  else if (['--set', '--reason', '--url'].includes(a)) {
    const v = process.argv[++i]
    if (v === undefined) usage()
    if (a === '--set') opts.set.push(v)
    else opts[a.slice(2)] = v
  } else if (a.startsWith('--')) usage()
  else words.push(a)
}
const show = words[0] === 'show'
const num = words[show ? 1 : 0]
if (!/^\d+$/.test(num ?? '') || words.length !== (show ? 2 : 1) || (!show && !opts.set.length)) usage()

const ROOT = process.env.CAREER_OPS_ROOT || dataRootFor(repoRootFrom(import.meta.url))
const path = Object.fromEntries(Object.entries({
  scouting: 'data/scouting.md', history: 'data/score-history.tsv', summaries: 'data/report-summaries.tsv', applications: 'data/applications.md',
}).map(([k, f]) => [k, join(ROOT, f)]))
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : '')
// scouting before applications, as merge-scouting takes them.
const locked = (keys, fn) => (keys.length ? withLockSync(lockPathFor(path[keys[0]]), () => locked(keys.slice(1), fn), { label: 'adjust-score' }) : fn())

/** The listing's report: the row's link, else the report that names the same posting. */
function findReport(row, url) {
  const linked = normalizeReportPath(reportLinkTarget(row.report) ?? '')
  if (/^reports\/tier-\d\//.test(linked) && !linked.split('/').includes('..') && existsSync(join(ROOT, linked))) return linked
  if (!url) return null
  for (const t of [1, 2, 3, 4]) {
    const dir = `reports/tier-${t}`
    if (!existsSync(join(ROOT, dir))) continue
    for (const f of readdirSync(join(ROOT, dir)).filter((x) => x.endsWith('.md'))) {
      const stated = /^\*\*URL:\*\*\s*(\S+)/m.exec(readFileSync(join(ROOT, dir, f), 'utf-8').slice(0, 8192))?.[1]
      if (stated && postingKey(stated) === postingKey(url)) return `${dir}/${f}`
    }
  }
  return null
}

function adjust() {
  const changes = parseChanges(opts.set)
  const profile = yaml.load(read(join(ROOT, 'user/profile.yml'))) ?? {}
  const p = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`

  return locked(Object.keys(path), () => {
    const text = Object.fromEntries(Object.entries(path).map(([k, f]) => [k, read(f)]))
    // Read before anything changes: the application is matched on the stored rows.
    const ids = identityReader(ROOT)
    const r = correctScore(text, { num, changes, reason: opts.reason, url: opts.url, date }, { scoring: profile.scoring ?? {}, calibration: calibrationOf(profile) })
    const next = { ...r.files, applications: text.applications }

    const app = refreshApplicationRows(text.applications.split('\n'), [{
      company: r.company, role: r.role, match: r.after.match, ease: r.after.ease, report: '—',
      identity: ids.identityOf(r.row), appNum: Number(/^PROMOTED-(\d+)/i.exec(r.row.hint)?.[1]) || undefined,
    }], { identityOf: (row) => ids.identityOf(row, null, { anyDate: true }) })
    next.applications = app.lines.join('\n')

    const from = findReport(r.row, r.url)
    let to = from
    if (from) {
      const wanted = from.replace(/tier-\d/, `tier-${r.after.tier.slice(1)}`)
      if (wanted !== from && !existsSync(join(ROOT, wanted)) && existsSync(join(ROOT, wanted, '..'))) to = wanted
      // Links to a moved report, plain or percent-encoded, follow it.
      if (to !== from) for (const k of ['scouting', 'applications']) for (const f of [(x) => x, encodeURI]) next[k] = next[k].replaceAll(f(from), f(to))
    }
    if (!opts.dry) {
      if (from) writeFileAtomic(join(ROOT, from), correctReport(read(join(ROOT, from)), r))
      if (to !== from) renameSync(join(ROOT, from), join(ROOT, to))
      for (const k of Object.keys(path)) if (next[k] !== text[k]) writeFileAtomic(path[k], next[k])
    }
    return { ...r, report: to, application: app.changed[0] ?? null }
  })
}

try {
  if (show) {
    const x = describeListing({ scouting: read(path.scouting), history: read(path.history) }, { num, url: opts.url })
    console.log(`#${num} ${x.company}: ${x.role}\n  Match ${x.match ?? '—'}, Ease ${x.ease ?? '—'}, ${VERDICT_LABELS[x.verdict] ?? x.verdict} (${x.tier}), eligibility ${x.eligibility}`)
    for (const [k, v] of Object.entries(x.dims)) console.log(`  ${k.padEnd(18)} ${String(v ?? '—').padEnd(4)} ${DIM_LABELS[k]}${k === 'salary_adj_city' ? ' (computed, not adjustable)' : ''}`)
  } else {
    const r = adjust()
    const side = (v) => `Match ${v.match}, Ease ${v.ease}, ${VERDICT_LABELS[v.verdict] ?? v.verdict} (${v.tier})`
    console.log(`${opts.dry ? 'Would correct' : 'Corrected'} #${num} ${r.company}: ${r.role}`)
    for (const m of r.moved) console.log(`  ${m.label} ${m.from} → ${m.to}`)
    console.log(`  ${side(r.before)}\n  → ${side(r.after)}`)
    if (r.rulesMoved) console.log('  Its old total came from earlier scoring rules, so the new one also reflects today\'s.')
    if (r.report) console.log(`  Report: ${r.report}`)
    if (r.application) console.log(`  Application #${r.application.num}: ${r.application.from} → ${r.application.to}`)
  }
} catch (err) {
  console.error(`error: ${err.message}; nothing was changed`)
  process.exit(1)
}
