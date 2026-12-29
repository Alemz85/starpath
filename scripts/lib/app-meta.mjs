/**
 * app-meta.mjs — context per application that the tracker row has no room
 * for: who referred it, the dates around it, and dated notes.
 *
 * The file is `application-meta.yml` beside the real applications.md (so it
 * follows the active profile, like status-log.tsv; `data/application-meta.yml`
 * without profiles). It is a sidecar, not extra tracker columns: the 10-column
 * tracker format is shared by every writer and reader, while this context is
 * optional, nested (a referral, a list of notes) and only matters to the user.
 *
 *   applications:
 *     - num: 7
 *       company: Nimbus Robotics
 *       role: Strategy Analyst
 *       referral:
 *         by: Jordan P.          # who referred you (free text)
 *         contact: 3             # optional: row # in data/network.md
 *         date: 2031-03-02       # when the referral was submitted
 *       applied_at: 2031-03-02
 *       posting_closed_at: 2031-03-20
 *       outcome_at: 2031-03-24
 *       notes:
 *         - date: 2031-03-24
 *           text: Rejected four days after the posting closed.
 *
 * Entries are matched like status-log rows: by number, with company and role
 * as a guard against a reused number. Dates are YYYY-MM-DD strings (loaded
 * with the YAML core schema, so they never turn into Date objects).
 *
 * A file that cannot be read in full (a YAML typo from a hand edit) is never
 * written over: updates throw EBADMETA and change nothing, and
 * readMetaResult() reports the problem to a reader.
 *
 * Every write takes the applications.md tracker lock (dir-lock.mjs) and writes
 * atomically. Used by scripts/app-meta.mjs and the app's main process (through
 * importRepoModule), so keep it free of process-wide side effects.
 * Unit-tested in app-meta.test.mjs.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import yaml from 'js-yaml'
import { parseAppRow } from './tracker-core.mjs'
import { acquireLock, lockPathFor, withLockSync } from './dir-lock.mjs'
import { resolveWriteTarget, writeFileAtomic } from './write-file-atomic.mjs'

export const META_NAME = 'application-meta.yml'

const HEADER = [
  '# Context per application: referral, timing and dated notes.',
  '# Matched to data/applications.md by number (company and role guard it).',
  '# Written by scripts/app-meta.mjs and the app; safe to edit by hand.',
  '',
].join('\n')

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DATE_FIELDS = ['applied_at', 'posting_closed_at', 'outcome_at']
const MAX_TEXT = 4000

function fail(code, message) {
  const e = new Error(message)
  e.code = code
  return e
}

/** The meta file that belongs to an applications.md (resolved through links). */
export function metaPathFor(appsFile) {
  return join(dirname(resolveWriteTarget(appsFile)), META_NAME)
}

const key = (s) => String(s ?? '').trim().toLowerCase()
const str = (v) => (v == null ? '' : String(v).trim())
const oneLine = (v) => str(v).replace(/\s+/g, ' ')

function dateOrNull(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10)
  const s = str(v)
  return DATE_RE.test(s) ? s : null
}

function validDate(v, field) {
  const s = str(v)
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    throw fail('EBADDATE', `${field} must be a date (YYYY-MM-DD), got "${s}"`)
  }
  return s
}

/* ───── Parse / serialize ────────────────────────────────────────── */

function normalizeReferral(r) {
  if (!r || typeof r !== 'object') return null
  const by = oneLine(r.by)
  const contact = Number.isInteger(Number(r.contact)) && Number(r.contact) > 0 ? Number(r.contact) : null
  const date = dateOrNull(r.date)
  if (!by && contact == null) return null
  return { by, contact, date }
}

function normalizeNotes(notes) {
  if (!Array.isArray(notes)) return []
  return notes
    .map((n) => (typeof n === 'string' ? { date: null, text: str(n) } : { date: dateOrNull(n?.date), text: str(n?.text) }))
    .filter((n) => n.text)
}

/** One entry, tolerant of hand edits (bad fields dropped, never thrown). */
export function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const num = Number(raw.num)
  if (!Number.isInteger(num) || num <= 0) return null
  const entry = {
    num,
    company: oneLine(raw.company),
    role: oneLine(raw.role),
    referral: normalizeReferral(raw.referral),
  }
  for (const f of DATE_FIELDS) entry[f] = dateOrNull(raw[f])
  entry.notes = normalizeNotes(raw.notes)
  return entry
}

/**
 * Parse the file's text → { entries, error }. `error` is null, or says why part
 * of the file could not be read (a YAML typo, no `applications:` list, an entry
 * with no number); `entries` then holds whatever could be.
 */
export function parseMetaResult(text) {
  if (!text || !String(text).trim()) return { entries: [], error: null }
  let doc
  try { doc = yaml.load(String(text), { schema: yaml.CORE_SCHEMA }) } catch (e) {
    const line = Number.isInteger(e?.mark?.line) ? ` on line ${e.mark.line + 1}` : ''
    return { entries: [], error: `${META_NAME} has a YAML error${line}: ${e?.reason ?? e?.message ?? e}` }
  }
  if (doc == null) return { entries: [], error: null }
  const list = Array.isArray(doc) ? doc : doc.applications
  if (list === null) return { entries: [], error: null }
  if (!Array.isArray(list)) return { entries: [], error: `${META_NAME} has no \`applications:\` list` }
  const all = list.map(normalizeEntry)
  const bad = all.findIndex((e) => !e)
  return { entries: all.filter(Boolean), error: bad === -1 ? null : `${META_NAME}: entry ${bad + 1} has no valid application number (num)` }
}

/** The readable entries only (missing, empty or unparseable → []); see parseMetaResult for the error. */
export function parseMeta(text) {
  return parseMetaResult(text).entries
}

/** Is there anything to keep in this entry? */
export function isEmptyEntry(e) {
  return !e.referral && DATE_FIELDS.every((f) => !e[f]) && e.notes.length === 0
}

function compact(e) {
  const out = { num: e.num }
  if (e.company) out.company = e.company
  if (e.role) out.role = e.role
  if (e.referral) {
    const r = {}
    if (e.referral.by) r.by = e.referral.by
    if (e.referral.contact != null) r.contact = e.referral.contact
    if (e.referral.date) r.date = e.referral.date
    out.referral = r
  }
  for (const f of DATE_FIELDS) if (e[f]) out[f] = e[f]
  if (e.notes.length) out.notes = e.notes.map((n) => (n.date ? { date: n.date, text: n.text } : { text: n.text }))
  return out
}

/** Entries → file text (sorted by number, empty entries dropped). */
export function serializeMeta(entries) {
  const kept = entries.filter((e) => !isEmptyEntry(e)).sort((a, b) => a.num - b.num).map(compact)
  return HEADER + yaml.dump({ applications: kept }, { schema: yaml.CORE_SCHEMA, lineWidth: 100, noRefs: true })
}

/* ───── Lookup ───────────────────────────────────────────────────── */

/** Does an entry belong to this application? Number first; company/role guard reuse of a number. */
export function entryMatches(entry, app) {
  if (entry.num !== Number(app.num)) return false
  if (!entry.company && !entry.role) return true
  return key(entry.company) === key(app.company) && key(entry.role) === key(app.role)
}

export function findEntry(entries, app) {
  return entries.find((e) => entryMatches(e, app)) ?? null
}

/* ───── Changes ──────────────────────────────────────────────────── */

/**
 * Apply a patch to one application's entry. Pure. `app` is the tracker row
 * ({ num, company, role }). Patch fields (all optional):
 *   referral: { by, contact?, date? } to set, or null to clear
 *   applied_at / posting_closed_at / outcome_at: 'YYYY-MM-DD', or null to clear
 *   addNote: { text, date? }  (date defaults to today)
 *   removeNote: index into the entry's notes
 * Returns { entries, entry } (entry is null when nothing is left).
 */
export function planMetaUpdate(entries, app, patch, { today } = {}) {
  if (!app || !Number.isInteger(Number(app.num))) throw fail('EBADTARGET', 'no application to update')
  if (!patch || typeof patch !== 'object') throw fail('EBADPATCH', 'patch must be an object')
  const existing = findEntry(entries, app)
  const entry = existing
    ? { ...existing, notes: [...existing.notes] }
    : { num: Number(app.num), referral: null, applied_at: null, posting_closed_at: null, outcome_at: null, notes: [] }
  // The tracker row is the truth for company and role.
  entry.company = oneLine(app.company)
  entry.role = oneLine(app.role)

  if ('referral' in patch) {
    if (patch.referral == null) entry.referral = null
    else {
      const r = patch.referral
      const by = oneLine(r.by).slice(0, 200)
      const contactRaw = r.contact == null || r.contact === '' ? null : Number(r.contact)
      if (contactRaw != null && (!Number.isInteger(contactRaw) || contactRaw <= 0)) {
        throw fail('EBADCONTACT', `contact must be a data/network.md row number, got "${r.contact}"`)
      }
      if (!by && contactRaw == null) throw fail('EBADREFERRAL', 'a referral needs who (by) or a network contact')
      const date = r.date == null || r.date === '' ? null : validDate(r.date, 'referral date')
      entry.referral = { by, contact: contactRaw, date }
    }
  }
  for (const f of DATE_FIELDS) {
    if (!(f in patch)) continue
    entry[f] = patch[f] == null || patch[f] === '' ? null : validDate(patch[f], f)
  }
  if (patch.addNote != null) {
    const text = str(typeof patch.addNote === 'string' ? patch.addNote : patch.addNote.text)
    if (!text) throw fail('EBADNOTE', 'a note needs text')
    if (text.length > MAX_TEXT) throw fail('EBADNOTE', `a note is at most ${MAX_TEXT} characters`)
    const rawDate = typeof patch.addNote === 'object' ? patch.addNote.date : null
    const date = rawDate ? validDate(rawDate, 'note date') : today ?? null
    entry.notes.push({ date, text })
  }
  if (patch.removeNote != null) {
    const i = Number(patch.removeNote)
    if (!Number.isInteger(i) || i < 0 || i >= entry.notes.length) throw fail('EBADNOTE', `no note #${patch.removeNote}`)
    entry.notes.splice(i, 1)
  }

  const rest = entries.filter((e) => e !== existing)
  if (isEmptyEntry(entry)) return { entries: rest, entry: null }
  return { entries: [...rest, entry], entry }
}

/* ───── I/O ──────────────────────────────────────────────────────── */

/** The meta file beside this applications.md → { entries, error } (missing → no entries, no error). */
export function readMetaResult(appsFile) {
  const file = metaPathFor(appsFile)
  return existsSync(file) ? parseMetaResult(readFileSync(file, 'utf-8')) : { entries: [], error: null }
}

/** Just the entries of readMetaResult(). */
export function readMeta(appsFile) {
  return readMetaResult(appsFile).entries
}

/** The tracker row for { num } or { company, role }; throws ENOAPP / EMISMATCH. */
export function resolveApp(appsFile, { num, company, role }) {
  if (!existsSync(appsFile)) throw fail('ENOAPP', 'applications.md does not exist')
  const rows = readFileSync(appsFile, 'utf-8').split('\n').map(parseAppRow).filter(Boolean)
  const hit = num != null
    ? rows.find((r) => r.num === Number(num))
    : rows.find((r) => key(r.company) === key(company) && key(r.role) === key(role))
  if (!hit) throw fail('ENOAPP', num != null ? `no application #${num}` : `no application ${company} — ${role}`)
  if (num != null && ((company && key(company) !== key(hit.company)) || (role && key(role) !== key(hit.role)))) {
    throw fail('EMISMATCH', `#${num} is ${hit.company} — ${hit.role}, not ${company} — ${role}`)
  }
  return { num: hit.num, company: hit.company, role: hit.role }
}

function todayLocal(now) {
  const d = now ?? new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The whole update, assuming the caller holds the tracker lock. */
export function updateMetaUnlocked({ appsFile, target, patch, now }) {
  const app = resolveApp(appsFile, target)
  const file = metaPathFor(appsFile)
  const { entries, error } = readMetaResult(appsFile)
  if (error) throw fail('EBADMETA', `${error}. Nothing was saved: fix ${file} first`)
  const out = planMetaUpdate(entries, app, patch, { today: todayLocal(now) })
  writeFileAtomic(file, serializeMeta(out.entries))
  return { app, entry: out.entry }
}

/** Synchronous update (CLI). Takes the applications.md lock. */
export function updateMeta(req) {
  if (!existsSync(req.appsFile)) throw fail('ENOAPP', 'applications.md does not exist')
  return withLockSync(lockPathFor(req.appsFile), () => updateMetaUnlocked(req), { label: 'app-meta cli', ...req.lockOpts })
}

/** Async update (Electron main: never blocks the event loop while waiting). */
export async function updateMetaAsync(req) {
  if (!existsSync(req.appsFile)) throw fail('ENOAPP', 'applications.md does not exist')
  const handle = await acquireLock(lockPathFor(req.appsFile), { label: 'app-meta app', ...req.lockOpts })
  try { return updateMetaUnlocked(req) } finally { handle.release() }
}
