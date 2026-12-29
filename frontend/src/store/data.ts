import { create } from 'zustand'
import { ipc } from '@/lib/ipc'
import { cellSafe, upsertApplicationRow, updateApplicationStatus } from '@/lib/applicationsDoc'
import { livenessKey, deriveLiveness, countScansThisMonth } from '@/lib/scanHistory'
import {
  addListingMark, indexListingMarks, removeListingMark, resolveMarkedListing,
  type ListingMarks, type MarkedListing,
} from '@/lib/listingMarks'
import { applicationOfListing, applicationRole, trackerRowUrl } from '@/lib/reportMatch'
import { localToday } from '@/lib/today'
import { coalesce } from '@/lib/coalesce'
import { normalizeEligibility, normalizeVerdict } from '@/lib/scoreBands'
import { normalizeTier } from '@/lib/tierLevers'
import { canWriteNow } from './dataRoot'
import type { ScoreEntry, ScoutingEntry, ApplicationEntry, PipelineUrl, ReportFile, AppStatus } from '@/types'
import type { StatusAmendResult, StatusChangeResult, StatusLogEntry } from '@/lib/statusLog'
import type { AppMetaEntry, AppMetaPatch, AppMetaUpdateResult } from '@/lib/appMeta'
import type { ApplicationWriteResult } from '@/lib/trackerWrite'
import { buildListingDateQueries, knownDeadline, listingDateKey, type ListingDatesMap } from '@/lib/listingDates'
import { isoDayOf, parseReportPosted } from '@/lib/postedDate'

/** Optional detail for a status change (all recorded in the status log). */
export interface StatusChangeDetail {
  /** YYYY-MM-DD, today or earlier; defaults to today. */
  date?: string
  /** Free text, e.g. the round a rejection came at. */
  stage?: string
  note?: string
  /** 'chat' when a chat confirm card made the change. */
  source?: 'app' | 'chat'
}

/** Which posting of a title a Hide / Discard is about. A ScoreEntry fits. */
export type PostingRef = Pick<MarkedListing, 'url' | 'date'> & { location?: string }

interface DataState {
  scoreHistory: ScoreEntry[]
  scouting:     ScoutingEntry[]
  applications: ApplicationEntry[]
  pipeline:     PipelineUrl[]
  reports:      ReportFile[]
  scansThisMonth: number   // unique scan-run dates in the current month
  liveness:     Record<string, 'active' | 'stale' | 'closed'>  // company|role key
  /** Listings the user discarded (`data/discarded.tsv`). Gone for good: the
   *  Database and Reports drop them. Their score-history rows stay on disk so
   *  analytics keep counting them. Ask with `.covers(entry)`: a mark is about
   *  a posting, not a title (lib/listingMarks). */
  discarded:    ListingMarks
  /** Listings the user hid (`data/hidden.tsv`): out of the default Database
   *  and Reports view, back with Show hidden or Unhide. */
  hidden:       ListingMarks
  /** Every status change on record (status-log.tsv beside applications.md),
   *  oldest first. Pair with `historyFor` / `rejectionStage` from
   *  `@/lib/statusLog` to read one application's history. */
  statusLog:    StatusLogEntry[]
  /** Referral, timing and dated notes per application
   *  (application-meta.yml beside applications.md). Read one with
   *  `metaFor` from `@/lib/appMeta`. */
  appMeta:      AppMetaEntry[]
  /** Deadline / posting date / first-scan date per listing from
   *  scan-history.tsv, keyed by `listingDateKey(company, role, url)` (every
   *  application and evaluated listing the scans saw). Filled just after the
   *  rest of a load; empty until then. */
  listingDates: ListingDatesMap
  /** Posting date from the report's `**Posted:**` header line, keyed by
   *  `listingDateKey(company, role, url)`. Only listings the scans have no posting
   *  date for are read (a URL-added listing has no other source), so it is
   *  filled a moment after `listingDates` and may be empty until then. */
  reportPosted: Record<string, string>
  loaded:       boolean
  loading:      boolean
  /** Why some data could not be read, in plain words; null when all of it
   *  was. What failed keeps its last good rows (empty on the first load). */
  loadError:    string | null
  /** Goes up with every finished load, for views that read files or queries
   *  of their own and should read them again. */
  loadCount:    number

  load:    () => Promise<void>
  refresh: (opts?: { resync?: boolean }) => Promise<void>

  // Application writeback. Every write is one call to main, which re-reads
  // data/applications.md under the tracker lock and changes the row there
  // (`tracker:upsert-application`); status changes go through
  // `tracker:set-status`, which also logs them. The chokidar watcher
  // resyncs the SQLite cache and refresh() mirrors disk into the renderer.
  promoteToApplication: (args: {
    company: string
    role: string
    /** Match / Ease written as the `M8.3 E5.6` Score cell (scoring v2 §8.3). */
    match: number | null
    ease: number | null
    tier: string
    reportPath?: string
    /** The posting, so its own deadline goes on the row, and a second city
     *  of a tracked title gets a row of its own ("Role (City)"). */
    url?: string
    location?: string
  }) => Promise<ApplicationWriteResult | null>
  /** The app's only status write: validated, locked and logged in main
   *  (scripts/lib/status-ledger.mjs). Resolves to the result (`ok: false`
   *  carries the reason), or null when writes are off (demo). */
  setApplicationStatus: (company: string, role: string, status: AppStatus, detail?: StatusChangeDetail) => Promise<StatusChangeResult | null>
  /** Correct the date and/or stage of the latest logged move to `status`
   *  (e.g. a rejection backfilled with an approximate date). Only the status
   *  log changes; `stage: ''` clears it. Null when writes are off (demo). */
  amendStatusEntry: (company: string, role: string, status: AppStatus, detail: { date?: string; stage?: string }) => Promise<StatusAmendResult | null>
  /** Change one application's referral, dates or notes. Main runs
   *  scripts/lib/app-meta.mjs under the tracker lock; the store then holds
   *  the file's new state. Null when writes are off (demo). */
  updateAppMeta: (app: { num: number; company: string; role: string }, patch: AppMetaPatch) => Promise<AppMetaUpdateResult | null>
  /** Hide a listing: added to data/hidden.tsv. Nothing else changes. Pass the
   *  row's `posting` (its URL and evaluation date) so the right one is marked
   *  when two postings share a title; without it the newest one is meant. */
  hideListing: (company: string, role: string, posting?: PostingRef) => Promise<void>
  /** Unhide: the marks covering the listing leave data/hidden.tsv. */
  unhideListing: (company: string, role: string, posting?: PostingRef) => Promise<void>
  /** Discard a listing for good: added to data/discarded.tsv (and taken out
   *  of hidden.tsv). A tracked application still open is moved to Discarded
   *  through the status ledger, so the move is logged; a rejected one keeps
   *  its status. Score-history rows stay so analytics remain intact.
   *  Resolves to why it failed (then nothing was discarded), or null. */
  discardListing: (company: string, role: string, posting?: PostingRef) => Promise<string | null>
}

export const useDataStore = create<DataState>((set) => ({
  scoreHistory: [],
  scouting:     [],
  applications: [],
  pipeline:     [],
  reports:      [],
  scansThisMonth: 0,
  liveness:     {},
  discarded:    indexListingMarks(null, []),
  hidden:       indexListingMarks(null, []),
  statusLog:    [],
  appMeta:      [],
  listingDates: {},
  reportPosted: {},
  loaded:       false,
  loading:      false,
  loadError:    null,
  loadCount:    0,

  load: async () => {
    const state = useDataStore.getState()
    if (state.loaded || state.loading) return
    set({ loading: true })
    try {
      await reload()
    } catch (e) {
      set({ loadError: loadFailure(['your data'], e) })
    } finally {
      // Loaded even when a source failed: the views show what there is and the
      // error says what is missing, instead of an endless "Loading…".
      set({ loading: false, loaded: true })
    }
  },

  // Overlapping calls share one run (rapid clicks of the Settings refresh
  // button, chokidar bursts): see lib/coalesce. Pass `{ resync: true }` to
  // force a full DB rebuild from disk; default re-reads what's already in the
  // DB (the watcher keeps it current).
  refresh: async (opts) => {
    set({ loading: true })
    try {
      if (opts?.resync) await ipc.db.resync()
      await reload()
    } catch (e) {
      set({ loadError: loadFailure(['your data'], e) })
    } finally {
      set({ loading: false })
    }
  },

  // The three writers below are no-ops in demo mode (read-only data): the
  // controls are disabled there, this is the backstop — main refuses the
  // write too (demo-read-only).
  promoteToApplication: async ({ company, role, match, ease, tier, reportPath, url, location }) => {
    if (!canWriteNow()) return null
    const { scouting, reports, listingDates, applications, scoreHistory } = useDataStore.getState()
    const result = await ipc.tracker.upsertApplication({
      company, role: applicationRole(applications, reports, { company, role, url, location }, scoreHistory), match, ease, tier, reportPath,
      deadline: knownDeadline({ company, role, url, match, ease }, scouting, reports, listingDates),
    })
    if (result && !result.ok) console.error(`[apply] ${company} — ${role}: ${result.error}`)
    // Refresh even when nothing changed: the listing was tracked already and
    // this store was behind, so Apply turns into the status dropdown.
    else await useDataStore.getState().refresh()
    return result
  },

  setApplicationStatus: async (company, role, status, detail) => {
    if (!canWriteNow()) return null
    const result = await ipc.tracker.setStatus({
      company: cellSafe(company), role: cellSafe(role), status,
      date: detail?.date, stage: detail?.stage, note: detail?.note,
      source: detail?.source ?? 'app',
    })
    if (!result) return null
    if (!result.ok) console.error(`[status] ${company} — ${role} → ${status}: ${result.error}`)
    else if (result.changed) await useDataStore.getState().refresh()
    return result
  },

  amendStatusEntry: async (company, role, status, detail) => {
    if (!canWriteNow()) return null
    const result = await ipc.tracker.amendStatus({
      company: cellSafe(company), role: cellSafe(role), status, date: detail.date, stage: detail.stage, source: 'app',
    })
    if (!result) return null
    if (!result.ok) console.error(`[status] amend ${company} — ${role} (${status}): ${result.error}`)
    else if (result.changed) await useDataStore.getState().refresh()
    return result
  },

  updateAppMeta: async (app, patch) => {
    if (!canWriteNow()) return null
    const res = await ipc.appMeta.update({ num: app.num, company: app.company, role: app.role, patch })
    if (res?.ok) {
      const appMeta = await ipc.appMeta.list().catch(() => null)
      if (appMeta) set({ appMeta })
    }
    return res
  },

  hideListing: async (company, role, posting) => {
    if (!canWriteNow()) return
    const history = useDataStore.getState().scoreHistory
    const listing = resolveMarkedListing({ company, role, url: posting?.url, date: posting?.date }, history)
    const raw = await ipc.readFile(HIDDEN_PATH)
    const next = addListingMark(raw, listing, localToday(), history)
    if (next !== (raw ?? '')) await ipc.writeFile(HIDDEN_PATH, next)
    marksWritten({ hidden: next })
  },

  unhideListing: async (company, role, posting) => {
    if (!canWriteNow()) return
    const history = useDataStore.getState().scoreHistory
    const listing = resolveMarkedListing({ company, role, url: posting?.url, date: posting?.date }, history)
    const raw = await ipc.readFile(HIDDEN_PATH)
    const next = removeListingMark(raw, listing, history)
    if (raw != null && next !== raw) await ipc.writeFile(HIDDEN_PATH, next)
    marksWritten({ hidden: next })
  },

  discardListing: async (company, role, posting) => {
    if (!canWriteNow()) return null
    const { scoreHistory: history, applications, reports } = useDataStore.getState()
    const listing = resolveMarkedListing({ company, role, url: posting?.url, date: posting?.date }, history)

    // 1. A tracked application still open moves to Discarded (logged in the
    //    status ledger, like the Applying board's discard). Rejected and
    //    already-closed rows keep what they say, and so does an application
    //    for another posting of the same title. First, so a refused move
    //    leaves the listing where it was instead of half discarded.
    const app = applicationOfListing(applications, reports, { ...listing, location: posting?.location }, history)
    if (app && !DISCARD_KEEPS.has(app.status)) {
      const moved = await ipc.tracker.setStatus({ company: app.company, role: app.role, status: 'Discarded', note: 'discarded in the app', source: 'app' })
      if (moved && !moved.ok) {
        console.error(`[status] ${app.company} — ${app.role} → Discarded: ${moved.error}`)
        return moved.error
      }
    }

    // 2. The discard log, then out of the hidden log (a discarded listing is
    //    gone, not hidden).
    const rawDiscarded = await ipc.readFile(DISCARDED_PATH)
    const nextDiscarded = addListingMark(rawDiscarded, listing, localToday(), history)
    if (nextDiscarded !== (rawDiscarded ?? '')) await ipc.writeFile(DISCARDED_PATH, nextDiscarded)
    const rawHidden = await ipc.readFile(HIDDEN_PATH)
    const nextHidden = removeListingMark(rawHidden, listing, history)
    if (rawHidden != null && nextHidden !== rawHidden) await ipc.writeFile(HIDDEN_PATH, nextHidden)

    // 3. Drop it from view now; the watcher's resync confirms it.
    marksWritten({ discarded: nextDiscarded, hidden: nextHidden })
    await useDataStore.getState().refresh()
    return null
  },
}))

/** The marks files as last read or written here. A load that read them before a
 *  Hide was written must not bring the listing back: `epoch` tells it so. */
const marksOnDisk = { hidden: null as string | null, discarded: null as string | null, epoch: 0 }

function marksWritten(next: { hidden?: string | null; discarded?: string | null }) {
  Object.assign(marksOnDisk, next)
  marksOnDisk.epoch++
  useDataStore.setState(state => ({
    hidden: indexListingMarks(marksOnDisk.hidden, state.scoreHistory),
    discarded: indexListingMarks(marksOnDisk.discarded, state.scoreHistory),
  }))
}

const HIDDEN_PATH = 'data/hidden.tsv'
const DISCARDED_PATH = 'data/discarded.tsv'

/** Statuses a discard leaves alone (the application already closed). */
const DISCARD_KEEPS: ReadonlySet<AppStatus> = new Set<AppStatus>(['Rejected', 'Discarded', 'SKIP'])

// ─── Loading ──────────────────────────────────────────────────────────────────

/** "Couldn’t read X and Y: reason". Electron wraps a handler's error; only the
 *  message inside is worth showing. */
function loadFailure(what: string[], e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  const reason = raw.replace(/^Error invoking remote method '[^']+':\s*(?:\w*Error:\s*)?/, '').trim()
  return `Couldn’t read ${what.join(', ')}${reason ? `: ${reason}` : ''}`
}

async function loadAll() {
  const failed: string[] = []
  let firstError: unknown = null
  // One unreadable source must not take the others down: it keeps its last
  // good rows (undefined here) and is named in `loadError`.
  const read = <T>(what: string, p: Promise<T>): Promise<T | undefined> => p.catch((e: unknown) => {
    console.error(`[data] ${what}:`, e)
    failed.push(what)
    firstError ??= e
    return undefined
  })
  const epoch = marksOnDisk.epoch
  const [apps, scouting, scoreRows, pipelineRows, reportRows, scanHistRaw, discardedRaw, hiddenRaw, statusLog, appMeta] = await Promise.all([
    read('applications', ipc.db.applications()),
    read('scouting', ipc.db.scouting()),
    read('evaluations', ipc.db.scoreHistory()),
    read('the inbox', ipc.db.pipeline()),
    read('reports', ipc.db.reports()),
    read('scan history', ipc.readFile('data/scan-history.tsv')),
    read('discarded listings', ipc.readFile(DISCARDED_PATH)),
    read('hidden listings', ipc.readFile(HIDDEN_PATH)),
    read('the status log', ipc.tracker.statusHistory()),
    read('referrals and notes', ipc.appMeta.read()),
  ])
  if (appMeta?.error) {
    failed.push('referrals and notes')
    firstError ??= new Error(appMeta.error)
  }

  const before = useDataStore.getState()
  const applications = apps === undefined ? before.applications : (apps ?? []).map(toApplicationEntry)
  const scoreHistory = scoreRows === undefined ? before.scoreHistory : (scoreRows ?? []).map(toScoreEntry)
  const reports = reportRows === undefined ? before.reports : (reportRows ?? []).map(toReportFile)
  if (epoch === marksOnDisk.epoch) {
    if (hiddenRaw !== undefined) marksOnDisk.hidden = hiddenRaw
    if (discardedRaw !== undefined) marksOnDisk.discarded = discardedRaw
  }
  useDataStore.setState({
    applications,
    scoreHistory,
    reports,
    ...(scouting !== undefined && { scouting: (scouting ?? []).map(toScoutingEntry) }),
    ...(pipelineRows !== undefined && { pipeline: (pipelineRows ?? []).map(toPipelineUrl) }),
    ...(scanHistRaw !== undefined && {
      scansThisMonth: countScansThisMonth(scanHistRaw),
      liveness: deriveLiveness(scanHistRaw),
    }),
    discarded:    indexListingMarks(marksOnDisk.discarded, scoreHistory),
    hidden:       indexListingMarks(marksOnDisk.hidden, scoreHistory),
    ...(statusLog !== undefined && { statusLog: statusLog ?? [] }),
    // A broken file yields no entries: the last good ones stay on screen.
    ...(appMeta !== undefined && !(appMeta?.error && appMeta.entries.length === 0) && { appMeta: appMeta?.entries ?? [] }),
    loadError:    failed.length > 0 ? loadFailure(failed, firstError) : null,
    loadCount:    before.loadCount + 1,
  })

  // Dates second: main joins every listing to scan-history in one pass, and
  // nothing above waits on it.
  const listingDates = await ipc.listings.dates(buildListingDateQueries(applications.map(a => ({ ...a, url: trackerRowUrl(a, reports) })), scoreHistory)).catch(() => null)
  useDataStore.setState({ listingDates: listingDates ?? {} })

  // Report posting dates third, off the load's critical path: only for the
  // listings scan-history gave no posting date.
  void loadReportPosted(useDataStore.getState().reports, listingDates ?? {})
}

/** Every load goes through here, so two never overlap. */
const reload = coalesce(loadAll)

// path@mtime → the report's `**Posted:**` day (null = read, none there), so a
// reload re-reads only reports that changed.
const reportPostedCache = new Map<string, string | null>()
const REPORT_READ_CONCURRENCY = 6

async function loadReportPosted(reports: ReportFile[], dates: ListingDatesMap) {
  const todo = reports.filter(r => !isoDayOf(dates[listingDateKey(r.company, r.role, r.url)]?.postedDate))
  const out: Record<string, string> = {}
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const r = todo[next++]
      const ck = `${r.path}@${r.mtime ?? 0}`
      let day = reportPostedCache.get(ck)
      if (day === undefined) {
        try { day = parseReportPosted(await ipc.readFile(r.path)) } catch { day = null }
        reportPostedCache.set(ck, day)
      }
      const key = listingDateKey(r.company, r.role, r.url)
      if (day && !out[key]) out[key] = day
    }
  }
  await Promise.all(Array.from({ length: Math.min(REPORT_READ_CONCURRENCY, todo.length) }, worker))
  useDataStore.setState({ reportPosted: out })
}

// ─── Scan-history derivations ───────────────────────────────────────────────
//
// The pure logic (entity key, discard parsing, liveness, monthly scan count)
// lives in `@/lib/scanHistory` so it's testable with an injectable clock — the
// store imports it above and owns only the I/O. `livenessKey` is re-exported
// for API stability (it's the canonical entity-key builder).
export { livenessKey }

// ─── Live reload ──────────────────────────────────────────────────────────────
//
// When chokidar detects a file change in the repo and the sync layer mutates
// the DB, main broadcasts `db:changed`. We re-pull silently so the UI mirrors
// disk without the user clicking refresh.

if (typeof window !== 'undefined') {
  // Defer subscription until window.electron is available (preload runs first
  // in production but not in plain-browser dev contexts).
  const subscribe = () => {
    if (!window.electron?.onDbChanged) return false
    ipc.db.onChanged(() => { void reload().catch(e => console.error('[data] reload failed:', e)) })
    return true
  }
  if (!subscribe()) {
    // Retry once after the next tick in case preload hasn't bridged yet.
    setTimeout(subscribe, 0)
  }
}

// ─── DB row → typed entity ────────────────────────────────────────────────────

import type {
  DbApplicationRow, DbScoutingRow, DbScoreHistoryRow, DbPipelineRow, DbReportRow,
} from '@/lib/ipc'

const KNOWN_STATUSES: AppStatus[] = ['Evaluated','Applied','Responded','Interview','Offer','Rejected','Discarded','SKIP']

function parseCitiesJson(raw: string | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(s => typeof s === 'string') : []
  } catch { return [] }
}

function toApplicationEntry(row: DbApplicationRow): ApplicationEntry {
  const status = (KNOWN_STATUSES as string[]).includes(row.status)
    ? row.status as AppStatus
    : 'Evaluated'
  return {
    num:      row.num,
    date:     row.date,
    company:  row.company,
    role:     row.role,
    score:    row.score_raw,
    status,
    pdf:      Boolean(row.pdf),
    deadline: row.deadline,
    report:   row.report,
    notes:    row.notes,
    entityId: row.entity_id ?? '',
    cities:   parseCitiesJson(row.cities),
  }
}

function toScoutingEntry(row: DbScoutingRow): ScoutingEntry {
  return {
    num:           row.num,
    date:          row.date,
    company:       row.company,
    role:          row.role,
    match:          row.match ?? null,
    ease:          row.ease ?? null,
    tier:          normalizeTier(row.tier) ?? 'T4',
    eligibility:   normalizeEligibility(row.eligibility),
    eligibilityReason: row.eligibility_reason ?? '',
    report:        row.report,
    deadline:      row.deadline,
    promotionHint: row.promotion_hint,
    notes:         row.notes,
    entityId:      row.entity_id ?? '',
    cities:        parseCitiesJson(row.cities),
  }
}

function toScoreEntry(row: DbScoreHistoryRow): ScoreEntry {
  return {
    date:              row.date,
    archetype:         row.archetype,
    skills_match:      row.skills_match ?? null,
    experience_bar:    row.experience_bar ?? null,
    competition:       row.competition ?? null,
    ease:              row.ease ?? null,
    growth_mobility:   row.growth_mobility ?? null,
    optionality_exit:  row.optionality_exit ?? null,
    brand_value:       row.brand_value ?? null,
    role_content:      row.role_content ?? null,
    best_cities:       row.best_cities ?? null,
    salary_adj_city:   row.salary_adj_city ?? null,
    work_life_balance: row.work_life_balance ?? null,
    match:              row.match ?? null,
    priority:          row.priority ?? null,
    eligibility:       normalizeEligibility(row.eligibility),
    eligibility_flags: row.eligibility_flags ?? '',
    verdict:           normalizeVerdict(row.verdict),
    best_fit_roles:    row.best_fit_roles,
    mode:              (row.mode === 'oferta' ? 'oferta' : 'scouting'),
    company:           row.company,
    role:              row.role,
    tier:              normalizeTier(row.tier, {
      verdict: normalizeVerdict(row.verdict), match: row.match, ease: row.ease,
      eligibility: normalizeEligibility(row.eligibility),
    }),
    source:            row.source,
    location:          row.location,
    employment_type:   row.employment_type,
    duration:          row.duration,
    salary_raw:        row.salary_raw,
    url:               row.url ?? '',
  }
}

function toPipelineUrl(row: DbPipelineRow): PipelineUrl {
  return {
    url:           row.url,
    addedDate:     row.added_date ?? undefined,
    isStale:       Boolean(row.is_stale),
    company:       row.company ?? undefined,
    title:         row.title ?? undefined,
    relevance:     row.relevance ?? undefined,
    relevanceNote: row.relevance_note ?? undefined,
  }
}

function toReportFile(row: DbReportRow): ReportFile {
  return {
    path:    row.path,
    company: row.company,
    role:    row.role,
    tier:    row.tier,
    url:     row.url ?? '',
    mtime:   row.mtime,
  }
}

// ─── applications.md helpers ──────────────────────────────────────────────────
//
// The pure table-transform logic (upsert / status rewrite, plus the row
// parsing primitives) now lives in `@/lib/applicationsDoc` so it can be
// unit-tested without dragging in zustand/ipc. The store imports them above
// and owns only the I/O. Re-exported here for API stability — they used to be
// defined in this file and a couple of call sites import them from here.
export { upsertApplicationRow, updateApplicationStatus }
