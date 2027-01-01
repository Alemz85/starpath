#!/usr/bin/env node

/**
 * scan.mjs — Zero-token portal scanner
 *
 * Reads Greenhouse, Ashby, Lever, Workday, SmartRecruiters and a few career
 * sites (Amazon, Google, Deel boards, public sitemaps) directly,
 * applies title filters from user/portals.yml, deduplicates against existing
 * history, ranks the survivors by relevance (best first), and appends them to
 * pipeline.md + scan-history.tsv.
 *
 * Zero Claude API tokens — pure HTTP + JSON.
 *
 * Providers: each ATS lives in scripts/providers/*.mjs (detect / fetch / optional
 * enrich / optional dedupKey; contract in lib/provider-registry.mjs). Adding an
 * ATS is adding a file there; a malformed provider is skipped, never fatal.
 *
 * Admission: every posting passes ONE gate (lib/admission-gate.mjs) — optional
 * data/blacklist.md → title → language → location → seen-set — the same gate
 * merge-scan-staging.mjs uses for JobSpy rows.
 *
 * Last scan: a completed run stamps data/last-scan.json (lib/last-scan.mjs), which
 * the weekly scheduled run reads: it fires only when no scan of any kind
 * happened in the last 7 days.
 *
 * Board health: data/portal-health.tsv remembers boards that fail; a board that
 * answers a real 404 on 3 consecutive scans is skipped for 30 days
 * (lib/portal-health.mjs). `--company` always probes.
 *
 * Transport: every request goes through lib/http.mjs (https only, per-ATS host
 * allowlist for portals.yml URLs, no redirects, private-address guard, bounded
 * timeout/body, retry with jitter).
 *
 * Per listing it also records, in header-named scan-history.tsv columns
 * (lib/scan-history.mjs): posted_date, deadline (only when the source states an
 * ISO date), the ATS-native posting_id / req_id, and `locations` — a multi-city
 * string split into separate locations. A listing passes the location gate when
 * ANY of its locations is allowed.
 *
 * Relevance ranking: postings that clear the 4-pass filter funnel are scored
 * and ordered best-first so the strongest matches sit at the top of the
 * pipeline (and surface first when the user evaluates). The score is a
 * transparent sum of signals — positive-keyword/phrase matches, the
 * seniority_boost band, freshness, and target-city specificity — and the
 * "why" is appended to each pipeline line. Tune the weights via
 * user/portals.yml › title_filter.relevance_weights (optional; safe defaults
 * apply). Scoring lives in scan-core.mjs (pure + unit-tested).
 *
 * Usage:
 *   node scripts/scan.mjs                  # scan all enabled companies
 *   node scripts/scan.mjs --dry-run        # preview without writing files
 *   node scripts/scan.mjs --company Cohere # scan a single company
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { lockPathFor, withLockSync } from './lib/dir-lock.mjs';
import { writeFileAtomic } from './lib/write-file-atomic.mjs';
import { pathToFileURL } from 'url';
import yaml from 'js-yaml';
import {
  rankOffers,
  formatRelevanceNote,
  parsePostingDate,
} from './scan-core.mjs';
import {
  canonicalizeUrl,
  seedScanSeen,
  postingIdKey,
  companyRoleKey,
  lastSeenOn,
  rowLocationTokens,
  appendScanDate,
} from './lib/merge-staging-core.mjs';
import { parseScoreHistory } from './lib/targeting-core.mjs';
import { parseAppRow } from './lib/tracker-core.mjs';
import { todayLocal } from './lib/status-ledger.mjs';
import { http as defaultHttp } from './lib/http.mjs';
import { splitLocations } from './lib/listing-fields.mjs';
import { ANY_LOCATION, daysBetween, recordLocations } from './lib/location-identity.mjs';
import {
  HISTORY_COLUMNS,
  parseHistoryFile,
  upgradeColumns,
  buildHistoryRow,
  getCell,
  setCells,
} from './lib/scan-history.mjs';
import { gateFromPortals } from './lib/admission-gate.mjs';
import { buildLastScan, writeLastScan } from './lib/last-scan.mjs';
import { normalizeJob } from './lib/job.mjs';
import { parkedEntries } from './lib/browser-read-core.mjs';
import { boardReported } from './lib/messages-core.mjs';
import { MESSAGES_REL, readMessages } from './lib/messages-store.mjs';
import { parallelFetch } from './lib/parallel.mjs';
import {
  loadProviders,
  detectProvider,
  makeProviderCtx,
  jobDedupKey,
  DEFAULT_MAX_PAGES,
} from './lib/provider-registry.mjs';
import {
  parseHealth,
  serializeHealth,
  boardKey,
  shouldSkip,
  recordOutcome,
  longEmptyBoards,
} from './lib/portal-health.mjs';

// The per-ATS parsers moved with their providers; re-exported so existing
// callers (and tests) keep importing them from here.
export { parseGreenhouse } from './providers/greenhouse.mjs';
export { parseAshby } from './providers/ashby.mjs';
export { parseLever } from './providers/lever.mjs';
export { parseSmartRecruiters } from './providers/smartrecruiters.mjs';
export { parseWorkday, applyWorkdayDetail } from './providers/workday.mjs';
const parseYaml = yaml.load;

// ── Config ──────────────────────────────────────────────────────────

const PORTALS_PATH = 'user/portals.yml';
const SCAN_HISTORY_PATH = 'data/scan-history.tsv';
const PIPELINE_PATH = 'data/pipeline.md';
const APPLICATIONS_PATH = 'data/applications.md';
const SCORE_HISTORY_PATH = 'data/score-history.tsv';
const AUDIT_STATE_PATH = 'data/filter-audit-state.json';
const BLACKLIST_PATH = 'data/blacklist.md';
const HEALTH_PATH = 'data/portal-health.tsv';

const AUDIT_REPORT_INTERVAL_DAYS = 30; // how often to print the full keyword health report

const CONCURRENCY = 10;

// Title / language / location filters live in ./scan-core.mjs and are assembled,
// together with the blacklist and the seen-set, by lib/admission-gate.mjs.
// ── Dedup ───────────────────────────────────────────────────────────

/**
 * Load scan-history.tsv into memory.
 * Returns { columns, rows: string[], urlToIndex: Map<canonicalUrl, rowIndex>,
 *           idToIndex: Map<portal:postingId, rowIndex> }
 * `columns` is the file's own header (old 8-column files included); rows are
 * the data lines (no header), ready to be mutated and re-saved.
 *
 * URLs are keyed under their CANONICAL form (canonicalizeUrl) so a re-seen
 * posting whose URL only differs by a tracking param / redirect wrapper maps
 * back onto the existing row — the same canonical space the dedup pass uses.
 */
function loadHistory() {
  if (!existsSync(SCAN_HISTORY_PATH)) {
    return { columns: [...HISTORY_COLUMNS], rows: [], urlToIndex: new Map(), idToIndex: new Map() };
  }

  const { columns, rows } = parseHistoryFile(readFileSync(SCAN_HISTORY_PATH, 'utf-8'));
  const urlToIndex = new Map();
  const idToIndex = new Map();
  rows.forEach((line, i) => {
    const url = line.split('\t')[0];
    if (url) urlToIndex.set(canonicalizeUrl(url), i);
    const idKey = postingIdKey(getCell(line, columns, 'portal'), getCell(line, columns, 'posting_id'));
    if (idKey) idToIndex.set(idKey, i);
  });

  return { columns, rows, urlToIndex, idToIndex };
}

/**
 * Rewrite the entire scan-history.tsv from in-memory rows. The header is
 * upgraded in place (known columns the file lacked are appended; existing
 * order and unknown columns are kept), so an old 8-column file becomes the
 * wide schema on its first write and old rows just have empty trailing cells.
 */
function saveHistory(columns, rows) {
  const content = upgradeColumns(columns).join('\t') + '\n' + rows.join('\n') + (rows.length > 0 ? '\n' : '');
  writeFileAtomic(SCAN_HISTORY_PATH, content);
}

/**
 * Save what this scan learned. The scan ran for minutes on the copy it read at
 * the start, and a liveness check, a JobSpy merge or a web-search row may have
 * changed the file since: re-read it under the lock and apply only this scan's
 * own changes to it.
 */
function recordScan(scanned, { offers, reseen, stillOpen, date }) {
  withLockSync(lockPathFor(SCAN_HISTORY_PATH), () => {
    const now = loadHistory();
    now.columns = upgradeColumns(now.columns);
    const rowNow = (idx) => now.urlToIndex.get(canonicalizeUrl(scanned.rows[idx].split('\t')[0]));
    const mine = new Map();
    for (const [idx, job] of reseen) {
      const at = rowNow(idx);
      if (at !== undefined) mine.set(at, job);
    }
    for (const idx of stillOpen) {
      const at = rowNow(idx);
      if (at !== undefined && !mine.has(at)) now.rows[at] = appendScanDate(now.rows[at], date);
    }
    updateScanDates(now.rows, now.columns, mine, date);
    addToHistory(now, offers.filter((o) => !now.urlToIndex.has(canonicalizeUrl(o.url))), date);
    saveHistory(now.columns, now.rows);
  }, { label: 'scan' });
}

// A posting that kept its id and URL but was off its board this long is a new
// round of the same programme. Much longer than for a new id: a board too large
// to read whole drops postings from view for weeks.
const SAME_POSTING_REOPEN_DAYS = 120;

/**
 * Does a posting the history already knows go back to the inbox? Yes when it
 * was written off as dead (and never scored) but is on its board again, or when
 * it returns after months away. Never while it is still waiting in Pending.
 */
export function isReopened(row, columns, { date, scoredUrls, pendingUrls }) {
  const url = canonicalizeUrl(getCell(row, columns, 'url'));
  if (pendingUrls.has(url)) return false;
  const dead = ['expired', 'skipped_expired'].includes(getCell(row, columns, 'status'));
  return (dead && !scoredUrls.has(url)) || daysBetween(lastSeenOn(row, columns), date) >= SAME_POSTING_REOPEN_DAYS;
}

/**
 * For listings already in scan-history, append today's date to their
 * scan_dates column and back-fill any date/id/location cell the old row lacks
 * from the freshly fetched posting (never overwriting a value already there);
 * an `expired` row is revived. Handles old rows that may not yet have the scan_dates column.
 */
function updateScanDates(rows, columns, reseen, date) {
  const scanIdx = columns.indexOf('scan_dates');
  for (const [idx, job] of reseen) {
    let row = rows[idx];
    const cols = row.split('\t');
    if (cols.length <= scanIdx) {
      // Migrate old row (pre-location schema): pad up to scan_dates, then set it
      while (cols.length < scanIdx) cols.push('');
      cols.push(date);
    } else {
      const existing = cols[scanIdx] || '';
      if (!existing.split('|').includes(date)) {
        cols[scanIdx] = existing ? `${existing}|${date}` : date;
      }
    }
    row = cols.join('\t');
    const fill = {
      posted_date: parsePostingDate(job.postedDate) || '',
      deadline: job.deadline || '',
      posting_id: job.externalId || '',
      req_id: job.requisitionId || '',
      locations: (job.locations || []).join('|'),
    };
    const patch = {};
    for (const [name, value] of Object.entries(fill)) {
      if (value && !getCell(row, columns, name)) patch[name] = value;
    }
    // The posting is on its board again: a row an earlier liveness check (or the
    // unreachable policy) declared dead is live, so revive it.
    if (['expired', 'skipped_expired'].includes(getCell(row, columns, 'status'))) {
      Object.assign(patch, { status: 'added', expired_reason: '', fetch_attempts: '', first_unreachable: '', last_error: '' });
    }
    rows[idx] = Object.keys(patch).length ? setCells(row, columns, patch) : row;
  }
}

/**
 * Collect every raw URL already seen across pipeline.md + applications.md (the
 * scan-history URLs are folded in separately via seedScanSeen's historyRows).
 * Returned RAW — seedScanSeen canonicalizes them into the dedup space.
 */
function loadSeenUrls() {
  const seen = new Set();

  // pipeline.md — extract URLs from checkbox lines (`- [x] #204 | <url> | …` too)
  if (existsSync(PIPELINE_PATH)) {
    const text = readFileSync(PIPELINE_PATH, 'utf-8');
    for (const match of text.matchAll(/^- \[[ x]\] (?:[^|\n]* \| )?(https?:\/\/\S+)/gm)) {
      seen.add(match[1]);
    }
    // Listings parked for a browser read (scripts/browser-read.mjs) left
    // Pending on purpose; finding them again must not re-queue them.
    for (const p of parkedEntries(text)) seen.add(p.url);
  }

  // applications.md — extract URLs from report links and any inline URLs
  if (existsSync(APPLICATIONS_PATH)) {
    const text = readFileSync(APPLICATIONS_PATH, 'utf-8');
    for (const match of text.matchAll(/https?:\/\/[^\s|)]+/g)) {
      seen.add(match[0]);
    }
  }

  return seen;
}

/**
 * Collect [company, role] pairs already in applications.md (scan-history's own
 * (company, role) keys are folded in by seedScanSeen via historyRows). Returned
 * as raw tuples; seedScanSeen normalizes + canonicalizes them so a `(m/f/d)` /
 * trailing-location title variant collapses onto the same dedup key. The tracker
 * has no location column, so the city comes from the role's score-history row
 * when it has one.
 */
function loadSeenCompanyRoles(scores) {
  const pairs = [];
  const locations = new Map();
  for (const r of scores) {
    if (r.location) locations.set(companyRoleKey(r.company, r.role), r.location);
  }
  if (existsSync(APPLICATIONS_PATH)) {
    const text = readFileSync(APPLICATIONS_PATH, 'utf-8');
    for (const line of text.split('\n')) {
      const row = parseAppRow(line);
      if (!row?.company || !row.role) continue;
      pairs.push([row.company, row.role, locations.get(companyRoleKey(row.company, row.role)) || '', row.date]);
    }
  }
  return pairs;
}

// ── Pipeline writer ─────────────────────────────────────────────────

/**
 * Render one pipeline checkbox line. Offers are expected to arrive ranked
 * best-first (see rankOffers); when an offer carries a `.relevance` score we
 * append a compact "relevance X.X — why" note to the line's tail. The frontend
 * pipeline parser only reads the leading URL (regex-anchored at line start), so
 * the trailing note is purely human-facing and never breaks dedup or parsing.
 */
function pipelineLine(o) {
  const base = `- [ ] ${o.url} | ${o.company} | ${o.title}`;
  const note = formatRelevanceNote(o.relevance);
  return note ? `${base} | ${note}` : base;
}

function appendToPipeline(offers) {
  if (offers.length === 0) return;
  withLockSync(lockPathFor(PIPELINE_PATH), () => appendPending(offers), { label: 'scan' });
}

function appendPending(offers) {
  let text = existsSync(PIPELINE_PATH) ? readFileSync(PIPELINE_PATH, 'utf-8') : '# Pipeline — Pending Evaluations\n';

  // Find "## Pending" section and append after it
  const marker = '## Pending';
  const idx = text.indexOf(marker);
  if (idx === -1) {
    // No Pending section — append at end before Processed
    const procIdx = text.indexOf('## Processed');
    const insertAt = procIdx === -1 ? text.length : procIdx;
    const block = `\n${marker}\n\n` + offers.map(pipelineLine).join('\n') + '\n\n';
    text = text.slice(0, insertAt) + block + text.slice(insertAt);
  } else {
    // Find the end of existing Pending content (next ## or end)
    const afterMarker = idx + marker.length;
    const nextSection = text.indexOf('\n## ', afterMarker);
    const insertAt = nextSection === -1 ? text.length : nextSection;

    const block = '\n' + offers.map(pipelineLine).join('\n') + '\n';
    text = text.slice(0, insertAt) + block + text.slice(insertAt);
  }

  writeFileAtomic(PIPELINE_PATH, text);
}

/** Append new offer rows to the in-memory history rows array. */
function addToHistory(history, offers, date) {
  const columns = upgradeColumns(history.columns);
  for (const o of offers) {
    history.urlToIndex.set(canonicalizeUrl(o.url), history.rows.length);
    const idKey = o.dedupKey || postingIdKey(o.source, o.externalId);
    if (idKey) history.idToIndex.set(idKey, history.rows.length);
    history.rows.push(buildHistoryRow({
      ...o,
      postedDate: parsePostingDate(o.postedDate) || '',
    }, date, columns));
  }
  history.columns = columns;
}

/** URLs still waiting for an evaluation: unticked lines, and listings parked for a browser read. */
function loadPendingUrls() {
  const text = existsSync(PIPELINE_PATH) ? readFileSync(PIPELINE_PATH, 'utf-8') : '';
  const urls = [...text.matchAll(/^- \[ \] (?:[^|\n]* \| )?(https?:\/\/\S+)/gm)].map((m) => m[1]);
  return new Set([...urls, ...parkedEntries(text).map((p) => p.url)].map(canonicalizeUrl));
}

// ── Main ────────────────────────────────────────────────────────────

const USAGE = `Usage: node scripts/scan.mjs [--dry-run] [--company <name>]

  (no flags)          scan every enabled company with a job-board API, and add
                      new postings to data/pipeline.md and data/scan-history.tsv
  --dry-run           same requests, writes nothing
  --company <name>    only companies whose name contains <name>
  --help              this text`;

/** Refuse anything unknown: a mistyped flag must not start a real scan. */
export function parseScanArgs(argv) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { code: 'EUSAGE' }); };
  const out = { dryRun: false, company: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') out.dryRun = true;
    else if (argv[i] === '--company') {
      out.company = argv[++i];
      if (!out.company || out.company.startsWith('--')) fail('--company needs a name');
    } else fail(`unknown argument "${argv[i]}"`);
  }
  return out;
}

/**
 * Run one scan. Exported so tests can drive it with a fake HTTP client in a
 * temp working directory; the CLI entry at the bottom just calls it.
 *
 * @param {object} [opts]
 * @param {string[]} [opts.argv] CLI args (`--dry-run`, `--company <name>`)
 * @param {ReturnType<typeof import('./lib/http.mjs').createHttp>} [opts.http] transport
 * @param {(line:string)=>void} [opts.log] stdout sink (default console.log)
 * @param {string} [opts.providersDir] provider modules directory (default scripts/providers)
 * @param {(ms:number)=>Promise<void>} [opts.sleep] injected into provider ctx
 * @param {number} [opts.maxPages] page ceiling per board (default 150)
 * @param {string} [opts.today] ISO date override (tests)
 * @returns {Promise<{rankedOffers: object[], errors: object[], dryRun: boolean, skippedBoards: object[], blacklisted: number}>}
 */
export async function runScan({
  argv = process.argv.slice(2),
  http: client = defaultHttp,
  log = console.log,
  providersDir,
  sleep,
  maxPages = DEFAULT_MAX_PAGES,
  today,
} = {}) {
  const { dryRun, company } = parseScanArgs(argv);
  const filterCompany = company?.toLowerCase() ?? null;

  // Audit stats are always tracked (zero cost — just memory counters)
  const auditStats = { negativeHits: {}, noPositiveMatch: 0 };

  // Load audit state to decide whether to print the monthly health report
  let auditState = { lastReportDate: null };
  try {
    if (existsSync(AUDIT_STATE_PATH)) {
      auditState = JSON.parse(readFileSync(AUDIT_STATE_PATH, 'utf-8'));
    }
  } catch { /* ignore malformed state */ }

  // 1. Read user/portals.yml
  if (!existsSync(PORTALS_PATH)) {
    throw new Error('user/portals.yml not found. Run onboarding first.');
  }
  // Ensure required directories exist (fresh setup) — never on a dry run.
  if (!dryRun) mkdirSync('data', { recursive: true });

  const date = today || todayLocal();
  const config = parseYaml(readFileSync(PORTALS_PATH, 'utf-8'));
  const companies = config.tracked_companies || [];

  // 2. The providers, then the enabled companies each one claims.
  const { providers } = await loadProviders({ dir: providersDir, log });
  const detected = companies
    .filter(c => c.enabled !== false)
    .filter(c => !filterCompany || c.name.toLowerCase().includes(filterCompany))
    .map(c => ({ entry: c, hit: detectProvider(c, providers) }));
  const claimed = detected.filter(d => d.hit);
  const skippedCount = companies.filter(c => c.enabled !== false).length - claimed.length;

  // 3. Dedup sets — seeded through the SAME canonical primitives the JobSpy
  //    merge path uses, so a re-seen posting whose URL only differs by a
  //    tracking param, or a `(m/f/d)` / trailing-location title variant of a
  //    role already in scan-history, collapses onto the existing entry instead
  //    of re-entering the pipeline.
  const history = loadHistory();
  const scores = existsSync(SCORE_HISTORY_PATH) ? parseScoreHistory(readFileSync(SCORE_HISTORY_PATH, 'utf-8')) : [];
  const known = { date, scoredUrls: new Set(scores.map((r) => canonicalizeUrl(r.url || ''))), pendingUrls: loadPendingUrls() };
  const seen = seedScanSeen({
    today: date,                                // a role gone from its board for a month may open again
    urls: loadSeenUrls(),                       // pipeline.md + applications.md URLs
    historyRows: history.rows,                  // scan-history URLs + (company, role) keys + posting ids
    historyColumns: history.columns,
    companyRolePairs: loadSeenCompanyRoles(scores), // applications.md (company, role) pairs
  });
  // A provider that normalises its identity key does so for history rows too.
  for (const { hit } of claimed) {
    if (typeof hit.provider.dedupKey !== 'function') continue;
    for (const row of history.rows) {
      if (getCell(row, history.columns, 'portal') !== `${hit.provider.id}-api`) continue;
      const id = getCell(row, history.columns, 'posting_id');
      if (id) seen.seenIds.add(jobDedupKey(hit.provider, { externalId: id }, `${hit.provider.id}-api`));
    }
  }

  // A role re-posted under a new id is still the same open job: keep the row we
  // know it by fresh, or it would count as gone and come back as "new" in a month.
  const markStillOpen = ({ key, places }) => {
    const rows = (roleRows.get(key) || []).filter((idx) => {
      const seenAt = rowLocationTokens(history.rows[idx], history.columns);
      return places.size === 0 || seenAt.size === 0 || [...places].some((p) => seenAt.has(p));
    });
    const last = (idx) => lastSeenOn(history.rows[idx], history.columns);
    if (rows.length) stillOpen.add(rows.reduce((a, b) => (last(b) > last(a) ? b : a)));
  };
  const roleRows = new Map();
  history.rows.forEach((row, idx) => {
    if (getCell(row, history.columns, 'status').startsWith('skipped_')) return;
    const key = companyRoleKey(getCell(row, history.columns, 'company'), getCell(row, history.columns, 'title'));
    if (key) roleRows.set(key, [...(roleRows.get(key) || []), idx]);
  });

  // The ONE admission gate: blacklist → title → language → location → seen-set.
  const blacklistText = existsSync(BLACKLIST_PATH) ? readFileSync(BLACKLIST_PATH, 'utf-8') : '';
  const gate = gateFromPortals(config, { auditStats, blacklistText, seen });

  // 4. Board health: skip boards that keep answering a real 404.
  const health = existsSync(HEALTH_PATH) ? parseHealth(readFileSync(HEALTH_PATH, 'utf-8')) : new Map();
  const healthBefore = serializeHealth(health);
  const skippedBoards = [];
  let blacklisted = 0;
  const targets = [];
  for (const d of claimed) {
    if (gate.blocksCompany(d.entry.name)) {
      blacklisted++;
      log(`⊘ ${d.entry.name} · blacklisted (${BLACKLIST_PATH}) — not fetched`);
      continue;
    }
    const key = boardKey(d.hit.provider.id, d.hit.api.url);
    const skip = filterCompany ? { skip: false } : shouldSkip(health, key, date);
    if (skip.skip) {
      skippedBoards.push({ company: d.entry.name, until: skip.until, reason: skip.reason });
      log(`⊘ ${d.entry.name} · dead board (${skip.reason}) — skipped until ${skip.until}`);
      continue;
    }
    targets.push({ ...d, key });
  }

  log(`Scanning ${targets.length} companies via API (${skippedCount} skipped — no API detected)`);
  if (dryRun) log('(dry run — no files will be written)\n');

  // 5. Fetch all APIs
  let totalFound = 0;
  let totalFiltered = 0;
  let totalLangFiltered = 0;
  let totalLocationFiltered = 0;
  let totalBlacklisted = 0;
  let totalDupes = 0;
  let totalReseen = 0;
  const newOffers = [];
  const reopened = [];          // postings the history knew, back in the inbox
  const stillOpen = new Set();  // history rows whose role is on the board under another posting
  const reseen = new Map();     // history row index → fresh posting (scan_dates bump + back-fill)
  const batchByKey = new Map(); // (company, role) key → [{ offer, places }] kept this run (for location union)
  const errors = [];

  const tasks = targets.map(({ entry: company, hit, key: boardId }) => async () => {
    const { provider, api } = hit;
    const startedAt = Date.now();
    log(`→ ${company.name} (${provider.id})`);
    let kept = 0;
    const ctx = makeProviderCtx(provider, { http: client, api, entry: company, maxPages, sleep, log, locationAllowed: gate.locationAllowed });
    const source = `${provider.id}-api`;
    /** Normalise a provider's posting and stamp its source and identity key. */
    const prep = (raw) => {
      const job = normalizeJob(raw, { company: company.name });
      if (!job) return null;
      const stamped = { ...job, source };
      stamped.dedupKey = jobDedupKey(provider, stamped, source);
      return gate.withLocations(stamped);
    };
    try {
      const raw = await provider.fetch(company, ctx);
      const jobs = (Array.isArray(raw) ? raw : []).map(prep).filter(Boolean);
      totalFound += jobs.length;

      // Phase 1 — blacklist / title / language, then READ-ONLY canonical dedup.
      // Known postings are final here (re-seen → scan_dates bump + back-fill);
      // the rest are candidates.
      const candidates = [];
      const unsure = [];
      for (const job of jobs) {
        const s = gate.screen(job);
        if (!s.ok) {
          if (s.stage === 'blacklist') totalBlacklisted++;
          else if (s.stage === 'title') totalFiltered++;
          else totalLangFiltered++;
          continue;
        }
        // Canonical dedup: exact (canonical) URL first, then the ATS posting id,
        // then normalized (company, role).
        const { decision, canonicalUrl, idKey, key: roleKey, places } = gate.classify(job);
        if (decision === 'duplicate-url' || decision === 'duplicate-id') {
          totalDupes++;
          // Bump scan_dates only when the posting is a known scan-history row
          // (not a pipeline/apps-only URL we don't own).
          const idx = history.urlToIndex.get(canonicalUrl) ?? (idKey ? history.idToIndex.get(idKey) : undefined);
          if (idx !== undefined) {
            reseen.set(idx, job);
            totalReseen++;
            if (isReopened(history.rows[idx], history.columns, known) && gate.locate(job).ok) {
              known.pendingUrls.add(canonicalizeUrl(getCell(history.rows[idx], history.columns, 'url')));
              reopened.push(job);
              kept++;
            }
          }
          continue;
        }
        if (decision === 'duplicate-role') {
          // "2 Locations" may be a new city of a known programme: the detail
          // request tells, so the verdict waits for it.
          const blockers = gate.seen.seenLocations.get(roleKey);
          if (provider.enrich && places.size === 0 && blockers && !blockers.has(ANY_LOCATION)) unsure.push(job);
          else { totalDupes++; markStillOpen({ key: roleKey, places }); }
          continue;
        }
        candidates.push(job);
      }

      // A provider may need a costly per-posting detail call for the real date /
      // location / id (Workday); it only ever runs on the survivors above.
      const enriched = typeof provider.enrich === 'function'
        ? (await provider.enrich([...candidates, ...unsure], ctx)).map(prep).filter(Boolean)
        : candidates;

      // Phase 2 — location gate, then claim the dedup keys (intra-scan dupes
      // among this company's candidates are caught here).
      for (const job of enriched) {
        if (!gate.locate(job).ok) {
          totalLocationFiltered++;
          continue;
        }
        const c = gate.classify(job);
        if (c.decision !== 'new') {
          totalDupes++;
          if (c.decision === 'duplicate-role' && !batchByKey.has(c.key)) markStillOpen(c);
          // The same role listed again in this very run, overlapping a city we
          // kept (or with no usable location): fold its extra cities into that
          // offer instead of dropping them. A new city of the role is its own
          // offer ('new' above), so it never lands here.
          if (c.decision === 'duplicate-role' && batchByKey.has(c.key)) {
            const kept = batchByKey.get(c.key);
            const target = c.places.size === 0
              ? kept[0]
              : kept.find((k) => [...c.places].some((p) => k.places.has(p)));
            if (target) {
              target.offer.locations = splitLocations([...target.offer.locations, ...job.locations], { knownPlaces: gate.knownPlaces });
              for (const p of c.places) target.places.add(p);
              // What the kept offer now says is what history will say next run.
              if (job.locations.length) recordLocations(gate.seen.seenLocations, c.key, c.places, date);
            }
          }
          continue;
        }
        gate.claim(c);
        const { _workdayPath, ...offer } = job;
        newOffers.push(offer);
        if (c.key) {
          if (!batchByKey.has(c.key)) batchByKey.set(c.key, []);
          batchByKey.get(c.key).push({ offer, places: new Set(c.places) });
        }
        kept++;
      }
      recordOutcome(health, {
        board: boardId, company: company.name, provider: provider.id, today: date,
        outcome: jobs.length === 0 ? 'empty' : 'ok',
      });
      const took = ((Date.now() - startedAt) / 1000).toFixed(1);
      log(`  ✓ ${company.name} · ${jobs.length} jobs · ${kept} kept (${took}s)`);
    } catch (err) {
      const took = ((Date.now() - startedAt) / 1000).toFixed(1);
      log(`  ✗ ${company.name} · ${err.message} (${took}s)`);
      errors.push({ company: company.name, error: err.message });
      recordOutcome(health, {
        board: boardId, company: company.name, provider: provider.id, today: date,
        outcome: err.status === 404 ? '404' : 'error', error: err.message,
      });
    }
  });

  await parallelFetch(tasks, CONCURRENCY);

  // 4b. Rank survivors best-first by relevance, so the strongest matches land at
  // the top of the pipeline (and surface first when the user evaluates). Every
  // offer in this batch is first-SEEN today, but each carries the ATS payload's
  // true `postedDate`, so freshness now separates a role posted this morning
  // from a long-open repost instead of treating the whole batch as equally new.
  // Weights and the seniority_boost list both come from user/portals.yml (no
  // hardcoded user data). See scan-core.mjs › rankOffers / scoreRelevance.
  const newUrls = new Set(newOffers.map((o) => o.url));
  const rankedOffers = rankOffers([...newOffers, ...reopened], config.title_filter || {}, {
    now: date,
    locationAllowlist: config.location_allowlist,
  });

  // 5. Write results (ranked order — best matches first in pipeline + history)
  if (!dryRun) {
    appendToPipeline(rankedOffers);
    if (newOffers.length > 0 || reseen.size > 0 || stillOpen.size > 0) {
      recordScan(history, { offers: rankedOffers.filter((o) => newUrls.has(o.url)), reseen, stillOpen, date });
    }
    if (serializeHealth(health) !== healthBefore) {
      writeFileSync(HEALTH_PATH, serializeHealth(health), 'utf-8');
    }
    // The weekly scheduled run counts a scan of any kind (lib/last-scan.mjs); a
    // single-company probe (`--company`) is not a scan of the portal list.
    // Non-fatal: the scan's results are already saved.
    if (!filterCompany) {
      try {
        writeLastScan(buildLastScan({ boards: targets.length, errors: errors.length, added: newOffers.length }));
      } catch (err) {
        log(`  ! could not record the scan time (${err.message})`);
      }
    }
  }

  // 6. Print summary
  log(`\n${'━'.repeat(45)}`);
  log(`Portal Scan — ${date}`);
  log(`${'━'.repeat(45)}`);
  log(`Companies scanned:     ${targets.length}`);
  log(`Total jobs found:      ${totalFound}`);
  if (blacklisted > 0 || totalBlacklisted > 0) {
    log(`Blacklisted:           ${blacklisted} companies not fetched, ${totalBlacklisted} postings removed`);
  }
  log(`Filtered by title:     ${totalFiltered} removed`);
  log(`Filtered by language:  ${totalLangFiltered} removed`);
  log(`Filtered by location:  ${totalLocationFiltered} removed`);
  log(`Duplicates:            ${totalDupes} skipped (${totalReseen} still open → scan_dates updated)`);
  log(`New offers added:      ${newOffers.length}`);
  if (reopened.length > 0) log(`Reopened:              ${reopened.length} known postings back on their board, returned to the inbox`);

  if (skippedBoards.length > 0) {
    log(`Dead boards skipped:   ${skippedBoards.length} (${skippedBoards.map(b => `${b.company} until ${b.until}`).join(', ')})`);
  }
  // Only boards the user has not been told about (Messages, dismissed ones too).
  const told = readMessages(MESSAGES_REL);
  for (const b of longEmptyBoards(health).filter((e) => !boardReported(told, e.company))) {
    log(`⚠  ${b.company}: board returned no postings on ${b.consecutive_empty} scans in a row — has the careers page moved?`);
  }

  if (errors.length > 0) {
    log(`\nErrors (${errors.length}):`);
    for (const e of errors) {
      log(`  ✗ ${e.company}: ${e.error}`);
    }
  }

  if (rankedOffers.length > 0) {
    log('\nNew offers (ranked by relevance, best first):');
    for (const o of rankedOffers) {
      const score = o.relevance ? o.relevance.score.toFixed(1).padStart(4) : ' n/a';
      log(`  [${score}] ${o.company} | ${o.title} | ${o.location || 'N/A'}`);
    }
    if (dryRun) {
      log('\n(dry run — run without --dry-run to save results)');
    } else {
      log(`\nResults saved to ${PIPELINE_PATH} and ${SCAN_HISTORY_PATH}`);
    }
  }

  log(`\n→ Run /career-ops pipeline to evaluate new offers.`);

  // ── Silent filter health check (runs every scan, reports conditionally) ──────

  const passCount = totalFound - totalFiltered - totalLangFiltered - totalLocationFiltered - totalBlacklisted;

  const daysSinceLastReport = auditState.lastReportDate
    ? (Date.now() - new Date(auditState.lastReportDate).getTime()) / (1000 * 60 * 60 * 24)
    : Infinity;

  const filterReport = filterHealth({ totalFound, totalBlacklisted, totalLangFiltered, totalLocationFiltered, passCount, auditStats });
  const overFilter = filterReport.overFilter;
  const monthlyDue = daysSinceLastReport >= AUDIT_REPORT_INTERVAL_DAYS && totalFound > 0;

  if (overFilter || monthlyDue) {
    log(`\n${'─'.repeat(50)}`);
    log(overFilter
      ? `⚠  FILTER HEALTH — Over-filter detected`
      : `Filter health check (monthly)`);
    log(`${'─'.repeat(50)}`);
    for (const line of filterReport.lines) log(line);
    if (overFilter) {
      log(`\n→ Negative keywords remove most on-target titles. Review the top blockers above.`);
      log(`  Use /career-ops to ask Claude for removal suggestions.`);
    }

    // Save last report date
    if (!dryRun) {
      try {
        writeFileSync(AUDIT_STATE_PATH, JSON.stringify({ lastReportDate: date }, null, 2), 'utf-8');
      } catch { /* non-fatal */ }
    }
  }

  return { rankedOffers, errors, dryRun, skippedBoards, blacklisted };
}

/**
 * Filter health from one scan's counts. Most postings on a big board match no
 * target keyword, and dropping them is the title filter working, so the
 * over-filter warning looks only at titles that DID match a target keyword:
 * it fires when the negative keywords remove more than half of them. Language
 * and location are reported but never blamed on the keywords.
 */
export function filterHealth({ totalFound, totalBlacklisted = 0, totalLangFiltered = 0, totalLocationFiltered = 0, passCount, auditStats }) {
  const hits = Object.entries(auditStats?.negativeHits || {}).sort(([, a], [, b]) => b - a);
  const negBlocked = hits.reduce((n, [, c]) => n + c, 0);
  const noTarget = auditStats?.noPositiveMatch || 0;
  const onTarget = Math.max(0, totalFound - totalBlacklisted - noTarget);
  const pct = (n, d) => (d > 0 ? (n / d * 100).toFixed(0) : '0');
  const passRate = totalFound > 0 ? (passCount / totalFound * 100) : 100;
  const overFilter = onTarget > 20 && negBlocked / onTarget > 0.5;

  const lines = [
    `Pass rate: ${passRate.toFixed(1)}%  (${passCount} of ${totalFound} postings)`,
    `  no target keyword in the title: ${noTarget} · negative keyword: ${negBlocked} · language: ${totalLangFiltered} · location: ${totalLocationFiltered}`,
    `Titles with a target keyword: ${onTarget}; negative keywords removed ${negBlocked} of them (${pct(negBlocked, onTarget)}%)`,
  ];
  const top = hits.filter(([, c]) => c > 0).slice(0, 5);
  if (top.length) {
    lines.push('Top blockers:');
    for (const [k, c] of top) lines.push(`  "${k}" — ${c} blocked (${pct(c, onTarget)}% of on-target titles)`);
  }
  const zero = hits.filter(([, c]) => c === 0).map(([k]) => k);
  if (zero.length) {
    lines.push(`Zero-hit keywords this scan (${zero.length} — possible dead weight):`);
    lines.push(`  ${zero.slice(0, 8).map((k) => `"${k}"`).join(', ')}`);
  }
  return { overFilter, passRate, onTarget, negBlocked, lines };
}

// CLI entry (skipped when imported by tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.slice(2).some((a) => a === '--help' || a === '-h')) {
    console.log(USAGE);
    process.exit(0);
  }
  runScan().catch(err => {
    console.error(err.code === 'EUSAGE' ? `${err.message}\n\n${USAGE}` : `Fatal: ${err.message}`);
    process.exit(err.code === 'EUSAGE' ? 2 : 1);
  });
}
