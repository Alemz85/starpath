// Application context — referral, timing and dated notes per application, as
// the app sees them.
//
// The file is `application-meta.yml` beside data/applications.md, read and
// written only by scripts/lib/app-meta.mjs (the CLI `app-meta.mjs`, and this
// app through the `app-meta:list` / `app-meta:update` IPC, which take the
// tracker lock). These are the shared shapes plus pure readers; keep the
// module free of zustand/ipc/React and of value imports (Electron main
// imports its types).

export interface AppReferral {
  /** Who referred the application (free text, e.g. "Jordan P."). */
  by: string
  /** Row number of the referrer in data/network.md, when known. */
  contact: number | null
  /** When the referral was submitted (YYYY-MM-DD). */
  date: string | null
}

export interface AppNote {
  date: string | null
  text: string
}

export interface AppMetaEntry {
  num: number
  company: string
  role: string
  referral: AppReferral | null
  applied_at: string | null
  posting_closed_at: string | null
  outcome_at: string | null
  notes: AppNote[]
}

/** The whole file: `error` says why part of it could not be read (a YAML typo
 *  from a hand edit), `entries` holds what could. */
export interface AppMetaReadResult {
  entries: AppMetaEntry[]
  error: string | null
}

/** A change to one application's context. Fields left out stay as they are;
 *  `null` (or '' for a date) clears one. */
export interface AppMetaPatch {
  referral?: { by: string; contact?: number | null; date?: string | null } | null
  applied_at?: string | null
  posting_closed_at?: string | null
  outcome_at?: string | null
  addNote?: { text: string; date?: string | null }
  /** Index into the entry's notes. */
  removeNote?: number
}

/** Identify the application by `num`; company + role guard a reused number. */
export interface AppMetaUpdateRequest {
  num: number
  company?: string
  role?: string
  patch: AppMetaPatch
}

export type AppMetaUpdateResult =
  | { ok: true; entry: AppMetaEntry | null }
  | { ok: false; error: string; code: string | null }

const key = (s: string | undefined | null) => String(s ?? '').trim().toLowerCase()

/** The context entry for an application: number first, company and role
 *  guard against a number that now points at another listing. */
export function metaFor(
  entries: readonly AppMetaEntry[],
  app: { num: number; company: string; role: string },
): AppMetaEntry | null {
  return entries.find(e =>
    e.num === app.num && ((!e.company && !e.role) || (key(e.company) === key(app.company) && key(e.role) === key(app.role))),
  ) ?? null
}

/** "Referred by Jordan P." — the badge text; null when there is no referral. */
export function referralLabel(r: AppReferral | null | undefined): string | null {
  if (!r) return null
  if (r.by) return `Referred by ${r.by}`
  if (r.contact != null) return `Referred by network #${r.contact}`
  return 'Referred'
}

const DAY_MS = 86_400_000

function dayNumber(iso: string | null | undefined): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const t = Date.parse(`${iso}T00:00:00Z`)
  return Number.isNaN(t) ? null : Math.round(t / DAY_MS)
}

/** Whole days from `a` to `b` (negative when b is earlier); null when either is missing. */
export function daysBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  const x = dayNumber(a)
  const y = dayNumber(b)
  return x == null || y == null ? null : y - x
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * Plain-language timing read-outs from the entry's dates, e.g.
 * "Applied 10 days before the posting closed", "Outcome 3 days after the
 * posting closed", "Outcome 13 days after applying". Only pairs that are both
 * known; nothing is inferred.
 */
export function timingSummary(e: Pick<AppMetaEntry, 'applied_at' | 'posting_closed_at' | 'outcome_at' | 'referral'>): string[] {
  const out: string[] = []
  const applied = e.applied_at ?? e.referral?.date ?? null
  const toClose = daysBetween(applied, e.posting_closed_at)
  if (toClose != null) {
    out.push(toClose > 0
      ? `Applied ${plural(toClose, 'day')} before the posting closed`
      : toClose === 0 ? 'Applied on the day the posting closed' : `Applied ${plural(-toClose, 'day')} after the posting closed`)
  }
  const afterClose = daysBetween(e.posting_closed_at, e.outcome_at)
  if (afterClose != null) {
    out.push(afterClose >= 0
      ? `Outcome ${afterClose === 0 ? 'on the day the posting closed' : `${plural(afterClose, 'day')} after the posting closed`}`
      : `Outcome ${plural(-afterClose, 'day')} before the posting closed`)
  }
  const afterApply = daysBetween(applied, e.outcome_at)
  if (afterApply != null && afterApply >= 0) out.push(`Outcome ${plural(afterApply, 'day')} after applying`)
  return out
}
