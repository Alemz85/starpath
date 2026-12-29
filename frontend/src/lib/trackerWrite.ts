// Row writes on data/applications.md, run in the main process as one locked
// step: take the tracker lock, re-read the file, apply the pure transform from
// lib/applicationsDoc.ts to what is on disk NOW, write atomically. The
// renderer used to read, transform and hand back the whole file, so a merge or
// a status change that landed in between was silently undone.
//
// The lock, the atomic write and the status log are the repo's own modules
// (scripts/lib), passed in: main loads them through importRepoModule, the test
// imports them directly. Status is not writable here; it goes through
// `tracker:set-status`, which logs it.

import fs from 'fs'
import {
  findApplicationRowIndex, isTableDataRow, splitRow,
  updateApplicationFields, upsertApplicationRow,
  type ApplicationFieldPatch,
} from './applicationsDoc'
import type { StatusLogEntry } from './statusLog'

/** What `tracker:upsert-application` takes: upsertApplicationRow's own args. */
export type ApplicationUpsertArgs = Parameters<typeof upsertApplicationRow>[1]

/** What `tracker:update-application-fields` takes. `patch` has no `status`:
 *  a status moves only through `tracker:set-status`, which logs it. */
export interface ApplicationFieldsArgs {
  company: string
  role: string
  patch: Omit<ApplicationFieldPatch, 'status'>
}

/** `content` is the file after the call; `changed` is false when nothing had
 *  to be written. Failures are values, never throws. */
export type ApplicationWriteResult =
  | { ok: true; content: string; changed: boolean }
  | { ok: false; error: string; code: string | null }

export interface TrackerModules {
  lock: {
    lockPathFor: (file: string) => string
    withLock: <T>(lockDir: string, fn: () => T | Promise<T>, opts?: { label?: string; timeoutMs?: number }) => Promise<T>
  }
  atomic: { writeFileAtomic: (file: string, content: string) => string }
  ledger: {
    ledgerPathFor: (appsFile: string) => string
    appendLedger: (ledgerFile: string, entries: StatusLogEntry[]) => void
  }
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** One table cell: a newline or a pipe would break the row apart. */
function cell(v: unknown, name: string, max = 500): string {
  if (typeof v !== 'string') throw fail('EBADARGS', `${name} must be a string`)
  return v.replace(/[\t\r\n]+/g, ' ').replace(/\|/g, '/').trim().slice(0, max)
}

function named(v: unknown, name: string): string {
  const s = cell(v, name)
  if (!s) throw fail('EBADARGS', `${name} is required`)
  return s
}

function asObject(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw fail('EBADARGS', 'request must be an object')
  return v as Record<string, unknown>
}

function upsertArgs(raw: unknown): ApplicationUpsertArgs {
  const r = asObject(raw)
  // Optional text fields go through as given, so one added to
  // upsertApplicationRow's args needs no change here.
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r)) {
    if (typeof v === 'string' && v !== '') out[k] = cell(v, k)
  }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return {
    ...out,
    company: named(r.company, 'company'),
    role: named(r.role, 'role'),
    tier: named(r.tier, 'tier'),
    match: num(r.match),
    ease: num(r.ease),
  }
}

function fieldsArgs(raw: unknown): ApplicationFieldsArgs {
  const r = asObject(raw)
  const p = asObject(r.patch)
  if (p.status !== undefined) throw fail('EBADARGS', 'a status changes through tracker:set-status, not here')
  const patch: ApplicationFieldsArgs['patch'] = {}
  if (p.deadline !== undefined) patch.deadline = cell(p.deadline, 'deadline', 40)
  if (p.notes !== undefined) patch.notes = cell(p.notes, 'notes', 4000)
  return { company: named(r.company, 'company'), role: named(r.role, 'role'), patch }
}

/** Only a missing file reads as empty; any other read error must stop the write. */
function readTracker(file: string): string {
  try { return fs.readFileSync(file, 'utf-8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw e
  }
}

async function locked(
  appsFile: string,
  mods: TrackerModules,
  prepare: () => { apply: (raw: string) => string; after?: (raw: string, next: string) => void },
): Promise<ApplicationWriteResult> {
  try {
    const { apply, after } = prepare()
    return await mods.lock.withLock(mods.lock.lockPathFor(appsFile), () => {
      const raw = readTracker(appsFile)
      const next = apply(raw)
      if (next === raw) return { ok: true as const, content: raw, changed: false }
      mods.atomic.writeFileAtomic(appsFile, next)
      after?.(raw, next)
      return { ok: true as const, content: next, changed: true }
    }, { label: 'starpath app' })
  } catch (e) {
    const err = e as Error & { code?: string }
    return { ok: false, error: err.message, code: err.code ?? null }
  }
}

/**
 * Add the listing to applications.md, or refresh its score and report link.
 * A new row also gets its origin row in the status log (`from` empty), as
 * merge-tracker and promote-to-applications write theirs.
 */
export function upsertApplicationLocked(
  appsFile: string, rawArgs: unknown, mods: TrackerModules, now: () => Date = () => new Date(),
): Promise<ApplicationWriteResult> {
  return locked(appsFile, mods, () => {
    const args = upsertArgs(rawArgs)
    return {
      apply: raw => upsertApplicationRow(raw, args),
      after: (raw, next) => {
        if (findApplicationRowIndex(raw.split('\n'), args.company, args.role) !== -1) return
        const lines = next.split('\n')
        const row = lines[findApplicationRowIndex(lines, args.company, args.role)]
        if (!row || !isTableDataRow(row)) return
        const [num, date, company, role, , status] = splitRow(row)
        try {
          mods.ledger.appendLedger(mods.ledger.ledgerPathFor(appsFile), [{
            num: Number(num), date, company, role, from: '', to: status, stage: '',
            source: 'app', note: '', logged_at: now().toISOString(),
          }])
        } catch (e) {
          // The row is already written: a missing origin row is repaired by
          // `set-status.mjs backfill`, a false "it failed" would not be.
          console.error('[tracker] could not log the new application:', e)
        }
      },
    }
  })
}

/** Set the deadline / notes of a tracked application; other cells stay. */
export function updateApplicationFieldsLocked(
  appsFile: string, rawArgs: unknown, mods: TrackerModules,
): Promise<ApplicationWriteResult> {
  return locked(appsFile, mods, () => {
    const { company, role, patch } = fieldsArgs(rawArgs)
    return {
      apply: raw => {
        if (findApplicationRowIndex(raw.split('\n'), company, role) === -1) {
          throw fail('ENOAPP', `${company} — ${role} is not in applications.md`)
        }
        return updateApplicationFields(raw, company, role, patch)
      },
    }
  })
}
