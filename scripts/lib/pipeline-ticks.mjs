/**
 * pipeline-ticks.mjs — close the Pending lines of listings that were already
 * evaluated (scripts/tick-pipeline.mjs does the locked I/O).
 *
 * The batch runner scores listings from batch/batch-input.tsv and its workers
 * may not write data/pipeline.md, so nothing ticked the lines those listings
 * came from: they stayed Pending and the next app run took them for new ones.
 * The runner now calls tick-pipeline.mjs after its merges.
 *
 *   evaluated → - [x] #204 | <url> | <Company> | <Role> | M 7.25 · E 5.95 | T2 | thin
 *               (blocked: … | Blocked | T4)
 *   duplicate → - [x] DUPE | <url> | <Company> | <Role> | → already evaluated
 *   closed    → moved to `## Filtered Out` as `posting closed — …`
 *
 * `evaluated` needs a row in data/score-history.tsv: a job marked completed that
 * wrote none was not evaluated, and its line stays Pending.
 *
 * URLs are compared by posting (evaluated-before.mjs › postingKey), so tracking
 * params and other links to the same posting id don't matter. No fs and no
 * clock here; tested in pipeline-ticks.test.mjs.
 */

import { createHash } from 'node:crypto'
import { postingKey } from './evaluated-before.mjs'
import { cell, closeInPipeline, filterOutInPipeline, jdSavedPath, namesFromPending, parsePendingLine } from './browser-read-core.mjs'
import { parseScoreHistory } from './targeting-core.mjs'

const EVALUATED = 'evaluated'

/** Marks from batch-state.tsv: what each finished job means for its pipeline line. */
export function marksFromBatchState(tsv) {
  const marks = []
  for (const line of String(tsv ?? '').split('\n')) {
    const [id, url, status, , , num, , reason] = line.split('\t')
    if (!/^\d+$/.test(id ?? '') || !/^https?:\/\//.test(url ?? '')) continue
    if (status === 'completed') marks.push({ url, kind: EVALUATED, num: /^\d+$/.test(num ?? '') ? num : '' })
    else if (status === 'skipped' && reason === 'duplicate') marks.push({ url, kind: 'duplicate' })
    else if (status === 'skipped' && reason === 'posting-closed') marks.push({ url, kind: 'closed' })
    // needs-browser-read is already parked; score-gate skips and failures run again.
  }
  return marks
}

/** The latest score-history row per posting. */
export function scoresByUrl(historyTsv) {
  const map = new Map()
  for (const r of parseScoreHistory(historyTsv)) {
    const key = postingKey(r.url)
    if (!key) continue
    const old = map.get(key)
    if (!old || r.date >= old.date) map.set(key, r)
  }
  return map
}

function outcomeFields(score) {
  if (!score) return []
  if (score.blocked) return ['Blocked', 'T4']
  if (!Number.isFinite(score.match) || !Number.isFinite(score.ease)) return []
  return [`M ${score.match} · E ${score.ease}`, score.tier, score.verdict].filter(Boolean)
}

/**
 * Apply `marks` to the Pending lines of pipeline.md. Lines that are already
 * ticked, filtered or parked are left alone, so running it twice changes
 * nothing. `hasNum(num, company)` says whether the tracker really holds that
 * number for that company (a merge can fold a listing into an older row).
 * Returns `{ text, ticked: [{ url, kind, line }] }`.
 */
export function tickPipeline(text, marks, { scores = new Map(), hasNum = () => true, date }) {
  const byUrl = new Map((marks ?? []).map((m) => [postingKey(m.url), m]))
  const ticked = []
  const closed = []
  const lines = String(text ?? '').split('\n').map((line) => {
    const p = parsePendingLine(line)
    const mark = p && byUrl.get(postingKey(p.url))
    if (!mark) return line
    const score = scores.get(postingKey(p.url))
    if (mark.kind === EVALUATED && !score) return line
    if (mark.kind === 'closed') { closed.push(p); return line }
    const { company, role } = namesFromPending(p.fields)
    const names = [cell(company), cell(role)].filter(Boolean)
    const num = mark.num && hasNum(Number(mark.num), company) ? `#${mark.num}` : ''
    const parts = mark.kind === 'duplicate'
      ? ['DUPE', p.url, ...names, '→ already evaluated']
      : [num, p.url, ...names, ...outcomeFields(score)].filter(Boolean)
    const out = `- [x] ${parts.join(' | ')}`
    ticked.push({ url: p.url, kind: mark.kind, line: out })
    return out
  })
  let next = lines.join('\n')
  for (const p of closed) {
    const { company, role } = namesFromPending(p.fields)
    const r = closeInPipeline(next, {
      url: p.url, date, why: 'found gone by the batch run', company: company || 'Unknown company', role: role || 'Unknown role',
    })
    next = r.text
    ticked.push({ url: p.url, kind: 'closed', line: r.line })
  }
  return { text: next, ticked }
}

/**
 * Pending lines whose URL already has a score: evaluated, but never ticked. A
 * line with a `JD saved:` note was put back on purpose and does not count.
 */
export function scoredButPending(text, scores) {
  return String(text ?? '').split('\n').flatMap((line) => {
    const p = parsePendingLine(line)
    return p && !jdSavedPath(line) && scores.has(postingKey(p.url)) ? [p.url] : []
  })
}

/** Short id of a Pending listing: the same whatever else moves in the file. */
export const pendingId = (url) => createHash('sha1').update(postingKey(url)).digest('hex').slice(0, 6)

const pendingNamed = (text) => String(text ?? '').split('\n').flatMap((line) => {
  const p = parsePendingLine(line)
  return p ? [{ id: pendingId(p.url), url: p.url, ...namesFromPending(p.fields) }] : []
})

/** One short line per Pending listing, for judging the inbox by title alone. */
export function pendingTitles(text, placeOf = () => '') {
  return pendingNamed(text).map((p) => [p.id, p.company || '?', p.role || '?', placeOf(p.url)].filter(Boolean).join(' | '))
}

/**
 * Move the listings in `groups` (`{ "<reason>": ["<id>", …] }`) from Pending to
 * `## Filtered Out`. Throws, changing nothing, on an id that is not Pending or
 * stands under two reasons: a mistyped id must not pass unnoticed.
 */
export function discardPending(text, groups, { date }) {
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) throw new Error('expected { "<reason>": ["<id>", …] }')
  const byId = new Map()
  for (const p of pendingNamed(text)) byId.set(p.id, [...(byId.get(p.id) ?? []), p])
  const reasonOf = new Map()
  const bad = []
  for (const [reason, ids] of Object.entries(groups)) {
    if (!cell(reason) || !Array.isArray(ids)) throw new Error('expected { "<reason>": ["<id>", …] }')
    for (const id of ids) {
      if (!byId.has(id)) bad.push(`${id} is not pending`)
      else if (reasonOf.has(id) && reasonOf.get(id) !== reason) bad.push(`${id} has two reasons`)
      reasonOf.set(id, reason)
    }
  }
  if (bad.length) throw new Error(bad.join('; '))
  const discarded = []
  let next = text
  for (const [id, reason] of reasonOf) {
    const { url, company, role } = byId.get(id)[0]
    const r = filterOutInPipeline(next, { url, date, reason: `${reason}, by title`, company: company || 'Unknown company', role: role || 'Unknown role' })
    next = r.text
    discarded.push({ url, line: r.line })
  }
  return { text: next, discarded }
}
