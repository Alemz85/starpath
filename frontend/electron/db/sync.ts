import fs from 'fs'
import path from 'path'
import type Database from 'better-sqlite3'
import { parseScouting, parseApplications, parsePipeline, parseReportPath } from '../../src/lib/parsers/markdown'
import { reportIdentity } from '../../src/lib/reportMatch'
import { parseScoreHistory } from '../../src/lib/parsers/tsv'
import { entityId, parseCities } from '../../src/lib/entityId'
import { assignVerdict, normalizeTier, parseScoreCell } from '../../src/lib/scoreBands'
import { getMeta, setMeta } from './schema'

// Build a (company, role) -> latest-location lookup from the
// score_history table. Used by syncApplications/syncScouting to
// compute entity_id + cities for each row at insert time. Returns the
// LATEST location for each (company, role) so re-evaluations promoting
// the entity to a different city (rare, but possible if the JD's
// location field changes) are reflected.
function buildLocationLookup(db: Database.Database): Map<string, string> {
  const rows = db.prepare(`
    SELECT company, role, location, MAX(date) AS d
    FROM score_history
    WHERE location <> ''
    GROUP BY company, role
  `).all() as Array<{ company: string; role: string; location: string }>
  const m = new Map<string, string>()
  for (const r of rows) m.set(`${r.company}::${r.role}`, r.location)
  return m
}

// Compute the entity fields for a (company, role) row given the
// location lookup. Returns ('', '[]') when no location can be resolved
// — the row will still index by entity_id, just with city-key 'unknown'.
function computeEntityFields(
  company: string,
  role: string,
  locLookup: Map<string, string>,
): { entity_id: string; cities: string } {
  const loc = locLookup.get(`${company}::${role}`) ?? ''
  const parsed = parseCities(loc)
  const id = entityId(company, role, parsed)
  return { entity_id: id, cities: JSON.stringify(parsed.cities) }
}

// Sources of truth on disk, relative to the data folder main passes in (the
// data root, or the repo on an un-migrated checkout). Report paths are stored
// relative to that same folder — `reports/tier-1/…` — which is exactly what
// the renderer hands back to fs:read. Frontend must never sync from elsewhere.
const FILES = {
  applications: 'data/applications.md',
  scouting:     'data/scouting.md',
  pipeline:     'data/pipeline.md',
  scoreHistory: 'data/score-history.tsv',
  reportsDir:   'reports',
} as const

function statMtime(absPath: string): number | null {
  try { return Math.floor(fs.statSync(absPath).mtimeMs) } catch { return null }
}

function read(absPath: string): string | null {
  try { return fs.readFileSync(absPath, 'utf-8') } catch { return null }
}

// Latest stored tier per (company, role) from score_history — the engine's
// own verdict → tier for that listing (spec §4).
function buildTierLookup(db: Database.Database): Map<string, string> {
  const rows = db.prepare(`
    SELECT company, role, tier, MAX(date) AS d
    FROM score_history
    WHERE tier <> ''
    GROUP BY company, role
  `).all() as Array<{ company: string; role: string; tier: string }>
  const m = new Map<string, string>()
  for (const r of rows) m.set(`${r.company}::${r.role}`, r.tier)
  return m
}

// An applications row's tier. v1 cut tiers from the Overall score (≥9 T1,
// ≥7 T2); v2 has no Overall, so the tier comes from evidence in order:
//   1. SKIP status → T4
//   2. the listing's latest score-history tier (the engine's verdict)
//   3. the report link's `reports/tier-N/` folder
//   4. a v2 `M.. E..` Score cell replayed through the verdict grid
// and stays '' otherwise (a legacy `X.X/10` cell carries no tier on its own).
function deriveAppTier(
  status: string,
  company: string,
  role: string,
  report: string,
  cell: ReturnType<typeof parseScoreCell>,
  tierLookup: Map<string, string>,
): string {
  if (status === 'SKIP') return 'T4'
  const stored = normalizeTier(tierLookup.get(`${company}::${role}`))
  if (stored) return stored
  const fromPath = report.match(/reports\/tier-([1-4])\//)
  if (fromPath) return `T${fromPath[1]}`
  if (cell && 'match' in cell) return assignVerdict({ match: cell.match, ease: cell.ease })?.tier ?? ''
  return ''
}

// ─── Per-source sync ──────────────────────────────────────────────────────────

export function syncApplications(db: Database.Database, dataPath: string): { changed: boolean; rows: number } {
  const fullPath = path.join(dataPath, FILES.applications)
  const mtime = statMtime(fullPath)
  if (mtime == null) return { changed: false, rows: 0 }

  const cached = getMeta(db, 'applications_mtime')
  if (cached === String(mtime)) return { changed: false, rows: 0 }

  const text = read(fullPath)
  if (text == null) return { changed: false, rows: 0 }

  const rows = parseApplications(text)
  const locLookup = buildLocationLookup(db)
  const tierLookup = buildTierLookup(db)
  const insert = db.prepare(`
    INSERT INTO applications (num, date, company, role, score_raw, match, ease, legacy_score, status, pdf, deadline, report, notes, tier, entity_id, cities)
    VALUES (@num, @date, @company, @role, @score_raw, @match, @ease, @legacy_score, @status, @pdf, @deadline, @report, @notes, @tier, @entity_id, @cities)
  `)

  const tx = db.transaction((entries: typeof rows) => {
    db.exec('DELETE FROM applications')
    for (const r of entries) {
      const cell = parseScoreCell(r.score)
      const entity = computeEntityFields(r.company, r.role, locLookup)
      insert.run({
        num: r.num,
        date: r.date,
        company: r.company,
        role: r.role,
        score_raw: r.score,
        match: cell && 'match' in cell ? cell.match : null,
        ease: cell && 'ease' in cell ? cell.ease : null,
        legacy_score: cell && 'legacy' in cell ? cell.legacy : null,
        status: r.status,
        pdf: r.pdf ? 1 : 0,
        deadline: r.deadline,
        report: r.report,
        notes: r.notes,
        tier: deriveAppTier(r.status, r.company, r.role, r.report, cell, tierLookup),
        entity_id: entity.entity_id,
        cities: entity.cities,
      })
    }
  })
  tx(rows)
  setMeta(db, 'applications_mtime', String(mtime))
  return { changed: true, rows: rows.length }
}

export function syncScouting(db: Database.Database, dataPath: string): { changed: boolean; rows: number } {
  const fullPath = path.join(dataPath, FILES.scouting)
  const mtime = statMtime(fullPath)
  if (mtime == null) return { changed: false, rows: 0 }

  const cached = getMeta(db, 'scouting_mtime')
  if (cached === String(mtime)) return { changed: false, rows: 0 }

  const text = read(fullPath)
  if (text == null) return { changed: false, rows: 0 }

  const rows = parseScouting(text)
  const locLookup = buildLocationLookup(db)
  const insert = db.prepare(`
    INSERT INTO scouting (num, date, company, role, match, ease, tier, eligibility, eligibility_reason, report, deadline, promotion_hint, notes, entity_id, cities)
    VALUES (@num, @date, @company, @role, @match, @ease, @tier, @eligibility, @eligibility_reason, @report, @deadline, @promotion_hint, @notes, @entity_id, @cities)
  `)

  const tx = db.transaction((entries: typeof rows) => {
    db.exec('DELETE FROM scouting')
    for (const r of entries) {
      const entity = computeEntityFields(r.company, r.role, locLookup)
      insert.run({
        num: r.num,
        date: r.date,
        company: r.company,
        role: r.role,
        match: r.match,
        ease: r.ease,
        tier: r.tier,
        eligibility: r.eligibility,
        eligibility_reason: r.eligibilityReason,
        report: r.report,
        deadline: r.deadline,
        promotion_hint: r.promotionHint,
        notes: r.notes,
        entity_id: entity.entity_id,
        cities: entity.cities,
      })
    }
  })
  tx(rows)
  setMeta(db, 'scouting_mtime', String(mtime))
  return { changed: true, rows: rows.length }
}

export function syncScoreHistory(db: Database.Database, dataPath: string): { changed: boolean; rows: number } {
  const fullPath = path.join(dataPath, FILES.scoreHistory)
  const mtime = statMtime(fullPath)
  if (mtime == null) return { changed: false, rows: 0 }

  const cached = getMeta(db, 'score_history_mtime')
  if (cached === String(mtime)) return { changed: false, rows: 0 }

  const text = read(fullPath)
  if (text == null) return { changed: false, rows: 0 }

  const rows = parseScoreHistory(text)
  // Strip portal-homepage URLs at ingestion so the cache's join key is
  // either listing-specific or empty (which falls back to (company, role)
  // matching in the renderer). Mirrors extractUrl's gate for reports.
  for (const r of rows) r.url = sanitizeListingUrl(r.url)
  const insert = db.prepare(`
    INSERT INTO score_history (
      date, archetype, skills_match, experience_bar, competition, ease,
      growth_mobility, optionality_exit, brand_value, role_content,
      best_cities, salary_adj_city, work_life_balance, match, priority,
      eligibility, eligibility_flags, verdict, best_fit_roles,
      mode, company, role, tier, source, location, employment_type, duration, salary_raw,
      url
    ) VALUES (
      @date, @archetype, @skills_match, @experience_bar, @competition, @ease,
      @growth_mobility, @optionality_exit, @brand_value, @role_content,
      @best_cities, @salary_adj_city, @work_life_balance, @match, @priority,
      @eligibility, @eligibility_flags, @verdict, @best_fit_roles,
      @mode, @company, @role, @tier, @source, @location, @employment_type, @duration, @salary_raw,
      @url
    )
  `)

  const tx = db.transaction((entries: typeof rows) => {
    db.exec('DELETE FROM score_history')
    for (const r of entries) insert.run(r)
  })
  tx(rows)
  setMeta(db, 'score_history_mtime', String(mtime))
  return { changed: true, rows: rows.length }
}

export function syncPipeline(db: Database.Database, dataPath: string): { changed: boolean; rows: number } {
  const fullPath = path.join(dataPath, FILES.pipeline)
  const mtime = statMtime(fullPath)
  if (mtime == null) return { changed: false, rows: 0 }

  const cached = getMeta(db, 'pipeline_mtime')
  if (cached === String(mtime)) return { changed: false, rows: 0 }

  const text = read(fullPath)
  if (text == null) return { changed: false, rows: 0 }

  const rows = parsePipeline(text)
  const insert = db.prepare(`
    INSERT OR REPLACE INTO pipeline (url, added_date, is_stale, company, title, relevance, relevance_note)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  const tx = db.transaction((entries: typeof rows) => {
    db.exec('DELETE FROM pipeline')
    for (const r of entries) {
      insert.run(
        r.url, r.addedDate ?? null, r.isStale ? 1 : 0,
        r.company ?? null, r.title ?? null, r.relevance ?? null, r.relevanceNote ?? null,
      )
    }
  })
  tx(rows)
  setMeta(db, 'pipeline_mtime', String(mtime))
  return { changed: true, rows: rows.length }
}

// Reports: walk the tree, store (path, mtime, derived metadata). The body is
// never cached — it's read on demand when the user opens a report.
export function syncReports(db: Database.Database, dataPath: string): { changed: boolean; rows: number } {
  const reportsDir = path.join(dataPath, FILES.reportsDir)
  if (!fs.existsSync(reportsDir)) {
    db.exec('DELETE FROM reports_index')
    return { changed: true, rows: 0 }
  }

  const seen: Array<{ path: string; mtime: number; company: string; role: string; tier: string; url: string }> = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(fp)
      else if (entry.name.endsWith('.md')) {
        const rel = path.relative(dataPath, fp)
        const parsed = parseReportPath(rel)
        if (!parsed) continue
        const mt = statMtime(fp)
        if (mt == null) continue
        // Pull URL from the report's `**URL:** ...` header line. Reports are
        // small; reading them at sync time is cheap and gives us the stable
        // join key against score_history.url.
        const text = read(fp) ?? ''
        const url = extractUrl(text)
        // The file name drops ( ) and friends (modes/scouting.md § File
        // Naming); the report's title keeps the role as the trackers spell
        // it, so index that when both name the same listing.
        const { company, role } = reportIdentity(parsed, text)
        seen.push({ path: rel.split(path.sep).join('/'), mtime: mt, company, role, tier: parsed.tier, url })
      }
    }
  }
  walk(reportsDir)

  // Compare against existing rows. Only touch what actually changed so
  // chokidar bursts (e.g. report regenerations) stay cheap.
  const existing = db.prepare(`SELECT path, mtime FROM reports_index`).all() as Array<{ path: string; mtime: number }>
  const existingMap = new Map(existing.map(r => [r.path, r.mtime]))

  const upsert = db.prepare(`
    INSERT OR REPLACE INTO reports_index (path, company, role, tier, url, mtime)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const del = db.prepare(`DELETE FROM reports_index WHERE path = ?`)

  let touched = 0
  const tx = db.transaction(() => {
    for (const r of seen) {
      if (existingMap.get(r.path) !== r.mtime) {
        upsert.run(r.path, r.company, r.role, r.tier, r.url, r.mtime)
        touched++
      }
      existingMap.delete(r.path)
    }
    for (const stale of existingMap.keys()) {
      del.run(stale)
      touched++
    }
  })
  tx()

  return { changed: touched > 0, rows: seen.length }
}

// Backfill score_history.url for legacy rows that pre-date the column.
// The match is on `(company, role)` against reports_index — for rows where
// the score-history TSV was written before url was added but a matching
// report markdown does have a URL header. Cheap: runs once after each sync.
function backfillScoreHistoryUrls(db: Database.Database): void {
  db.exec(`
    UPDATE score_history AS s
    SET url = (
      SELECT r.url FROM reports_index r
      WHERE r.url <> ''
        AND LOWER(TRIM(r.company)) = LOWER(TRIM(s.company))
        AND (
          LOWER(TRIM(r.role)) = LOWER(TRIM(s.role))
          OR LOWER(TRIM(r.role)) LIKE LOWER(TRIM(s.role)) || '%'
          OR LOWER(TRIM(s.role)) LIKE LOWER(TRIM(r.role)) || '%'
        )
      LIMIT 1
    )
    WHERE s.url = ''
      AND EXISTS (
        SELECT 1 FROM reports_index r
        WHERE r.url <> ''
          AND LOWER(TRIM(r.company)) = LOWER(TRIM(s.company))
      )
  `)
}

// Hosts that serve company-level portal homepages. A URL on one of these
// hosts whose path is empty or a single slug (no `/jobs/...`, no token
// segment, no listing query param) is a careers homepage — NOT a listing
// URL. Storing it as a join key would collide every listing at that
// company onto the same row, so we treat it as no URL.
const PORTAL_HOMEPAGE_HOSTS = new Set([
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'boards.eu.greenhouse.io',
  'jobs.ashbyhq.com',
  'jobs.lever.co',
  'careers.smartrecruiters.com',
  'jobs.smartrecruiters.com',
])

const LISTING_QUERY_KEYS = ['gh_jid', 'gh_src', 'jobid', 'job_id', 'id', 'postingid']

function looksLikePortalHomepage(rawUrl: string): boolean {
  let u: URL
  try { u = new URL(rawUrl) } catch { return false }
  if (!PORTAL_HOMEPAGE_HOSTS.has(u.host)) return false
  const segs = u.pathname.split('/').filter(Boolean)
  if (segs.length > 1) return false  // has a sub-path → likely listing
  for (const k of LISTING_QUERY_KEYS) {
    if (u.searchParams.has(k)) return false
  }
  return true
}

// Common gate for any URL we're about to store as a join key. Returns
// '' for anything that isn't a valid http(s) URL or that looks like a
// bare portal homepage. Used by both the report `**URL:**` extractor
// and the score_history.url ingestion path so the cache never holds a
// URL that would silently collide unrelated listings.
function sanitizeListingUrl(raw: string): string {
  const u = (raw ?? '').trim()
  if (!u || !/^https?:\/\//i.test(u)) return ''
  if (looksLikePortalHomepage(u)) return ''
  return u
}

// Pull "**URL:** https://..." out of a report's body. The colon may be
// followed by any whitespace; the URL ends at the first whitespace.
function extractUrl(text: string): string {
  const m = text.match(/^\*\*URL:\*\*\s*(\S+)/im)
  if (!m) return ''
  return sanitizeListingUrl(m[1])
}

// ─── Public entry points ──────────────────────────────────────────────────────

export interface SourceResult { changed: boolean; rows: number; error?: string }

const lastError = new Map<string, string>()

/** Sync one source on its own: a file that cannot be loaded keeps its last
 *  cached rows and is logged (once per message), and never stops the others. */
export function runSource(name: string, sync: () => SourceResult): SourceResult {
  try {
    const out = sync()
    lastError.delete(name)
    return out
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    if (lastError.get(name) !== error) console.error(`[db] ${name} sync failed:`, e)
    lastError.set(name, error)
    return { changed: false, rows: 0, error }
  }
}

export function syncAll(db: Database.Database, dataPath: string, opts: { force?: boolean } = {}) {
  if (opts.force) {
    setMeta(db, 'applications_mtime', '')
    setMeta(db, 'scouting_mtime',     '')
    setMeta(db, 'score_history_mtime','')
    setMeta(db, 'pipeline_mtime',     '')
    db.exec('DELETE FROM reports_index')
  }

  // score_history must sync FIRST: applications/scouting derive their
  // entity_id and cities columns from the latest matching location in
  // score_history. Reports + pipeline are independent and can run in
  // any order after.
  const scores  = runSource('score_history', () => syncScoreHistory(db, dataPath))
  const apps    = runSource('applications', () => syncApplications(db, dataPath))
  const scout   = runSource('scouting', () => syncScouting(db, dataPath))
  const pipe    = runSource('pipeline', () => syncPipeline(db, dataPath))
  const reports = runSource('reports', () => syncReports(db, dataPath))

  // Reports may have been synced after score_history; backfill URLs from
  // report markdown for any legacy score-history rows that lack one.
  if (scores.changed || reports.changed) backfillScoreHistoryUrls(db)

  return { applications: apps, scouting: scout, scoreHistory: scores, pipeline: pipe, reports }
}
