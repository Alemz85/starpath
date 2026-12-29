/**
 * merge-staging-core.mjs — pure merge math for the JobSpy staging → canonical
 * merge, extracted from merge-scan-staging.mjs so it can be unit-tested in
 * isolation (no filesystem).
 *
 * The script (merge-scan-staging.mjs) keeps the file IO + rename/archive
 * choreography; the parsing/dedup/append math lives here.
 *
 * ── Why a (company, role) dedup pass on top of URL dedup ──────────────────
 * Aggregators (Indeed, Google Jobs) surface the SAME posting under MULTIPLE
 * distinct URLs — Google's redirect link, Indeed's `job_url`, the employer's
 * `job_url_direct`, tracking-param variants, etc. URL-only dedup therefore
 * lets one real job re-enter the pipeline several times across runs, forcing
 * the user to triage the same role two or three times.
 *
 * This module collapses staging rows to a normalized (company, role) key —
 * built on the same primitives the rest of the system uses (see
 * lib/dedup-index.mjs) — and drops a staging row when that key already exists
 * in scan-history OR was already accepted earlier in the same merge. URL
 * dedup still runs first (it's exact and cheap); company+role dedup is the
 * semantic safety net.
 *
 * ── Two extra quality layers added on top of the base scheme ──────────────
 *  1. URL canonicalization (canonicalizeUrl): strips tracking params and
 *     unwraps Google-Jobs redirect wrappers BEFORE the exact-URL compare, so
 *     `…/job?utm_source=x` and the bare `…/job` collapse to one row instead
 *     of two. This catches a whole class of cross-URL dupes that the
 *     (company, role) pass would otherwise have to clean up — and that it
 *     CAN'T clean up when the title/company strings also differ slightly.
 *  2. Role canonicalization (canonicalizeRole): strips the boilerplate
 *     aggregators staple onto titles — `(m/f/d)`, ` - Remote`, ` | Dublin`,
 *     contract/seniority/req-id noise — so near-duplicate title variants of
 *     the same job collapse to one (company, role) key instead of slipping
 *     through as "different roles".
 *
 * Both layers are conservative: when in doubt they keep the row (fail-open on
 * dedup, so we never silently lose a genuinely new posting), and low-quality
 * guarding (isLowQualityRow) only drops rows with no usable signal at all.
 */

import { normalizeCompany, normalizeRole } from './dedup-index.mjs';
import { createHash } from 'node:crypto';
import {
  HISTORY_COLUMNS,
  alignRow,
  getCell,
  setCells,
  parseHistoryFile,
  pickDisplayDate,
} from './scan-history.mjs';
import { parseLocationsCell } from './listing-fields.mjs';
import { parsePostingUrl } from './ats-url.mjs';
import { ANY_LOCATION, REOPEN_AFTER_DAYS, isCityPhrase, locationTokens, recordLocations, isNewLocation } from './location-identity.mjs';

// The ORIGINAL scan-history header (8 columns): what every scan-history.tsv
// must at least carry, and what `npm run doctor` validates against. The files
// the scanner writes are wider (HISTORY_COLUMNS in scan-history.mjs adds
// posted_date / deadline / posting_id / req_id / locations); readers find
// columns by name, so both shapes are valid.
export const HISTORY_HEADER = HISTORY_COLUMNS.slice(0, 8).join('\t');

// scan-history.tsv column order (0-indexed)
const COL_URL = 0;
const COL_TITLE = 3;
const COL_COMPANY = 4;

// ── URL canonicalization ───────────────────────────────────────────────────

// Query params that never identify the posting — pure tracking / session noise.
const TRACKING_PARAM_RE =
  /^(utm_[a-z]+|gclid|fbclid|mc_[a-z]+|ref|referrer|source|src|campaign|cmp|spreadsheet|trk|trackingid|recommended|from|origin|sid|cid|igshid|_ga|gh_src)$/i;

/**
 * A Workday posting's identity path. The scanner used to store
 * `https://{tenant}.wdN.myworkdayjobs.com/job/…` (no career-site segment, a 404
 * as a page); it now stores the real `/{site}/job/…` (optionally behind a locale).
 * Everything before the first `job` segment is presentation, not identity, so
 * it is dropped: already-seen postings stay seen across the URL change.
 * Non-Workday hosts, and Workday paths with no `job` segment, are untouched.
 */
export function workdayIdentityPath(hostname, pathname) {
  if (!/\.wd\d+\.myworkdayjobs\.com$/i.test(hostname)) return pathname;
  const segs = pathname.split('/').filter(Boolean);
  const at = segs.indexOf('job');
  if (at < 1 || segs.length < at + 2) return pathname;
  return `/${segs.slice(at).join('/')}`;
}

/**
 * Canonicalize a job URL for exact-match dedup. Best-effort and fail-open:
 * any URL we can't parse is returned trimmed-but-otherwise-untouched so it
 * still dedups against an identical raw string.
 *
 * Steps:
 *  - unwrap Google-Jobs / generic redirect wrappers (?url=…, ?q=…, ?continue=…)
 *  - lowercase scheme + host, drop a leading `www.`
 *  - strip tracking query params (keep functional ones like `jk`, `gh_jid`)
 *  - drop the fragment and any trailing slash on the path
 *  - career sites in SLUGGED_SITES: host + posting id (locale and slug change)
 *  - Workday: drop the locale + career-site segments before `/job/`, so the
 *    stored page URL (`/<site>/job/…`) and the siteless form older scans wrote
 *    (`/job/…`) are ONE identity (see workdayIdentityPath)
 */
// Old hosts that only redirect to the current one: one posting, one identity.
const HOST_ALIASES = {
  'careers.factorialhr.com': 'careers.factorial.com',
  'careers.smartrecruiters.com': 'jobs.smartrecruiters.com',
};

const SLUGGED_SITES = new Set(['amazon', 'picnic', 'factorial']);

export function canonicalizeUrl(raw) {
  if (!raw) return raw;
  const trimmed = String(raw).trim();
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed;
  }

  // Unwrap one level of redirect wrapper (Google Jobs, generic ?url=/?q=).
  for (const k of ['url', 'q', 'continue', 'target', 'redirect']) {
    const inner = url.searchParams.get(k);
    if (inner && /^https?:\/\//i.test(inner)) {
      try {
        url = new URL(inner);
        break;
      } catch {
        /* keep outer */
      }
    }
  }

  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
  url.hostname = HOST_ALIASES[url.hostname] || url.hostname;
  url.hash = '';
  url.pathname = workdayIdentityPath(url.hostname, url.pathname);
  // Career sites that hang a changing locale and title slug on a stable id.
  const site = parsePostingUrl(url.toString());
  if (SLUGGED_SITES.has(site?.ats)) return `https://${url.hostname}/${site.id}`;

  // Drop tracking params, keep the rest in a stable (sorted) order.
  const kept = [];
  for (const [k, v] of url.searchParams.entries()) {
    if (!TRACKING_PARAM_RE.test(k)) kept.push([k, v]);
  }
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = '';
  for (const [k, v] of kept) url.searchParams.append(k, v);

  // Normalize trailing slash on the path (but keep a bare "/").
  let out = url.toString();
  out = out.replace(/\/(\?|$)/, '$1');
  return out;
}

// ── Role canonicalization ──────────────────────────────────────────────────

// Boilerplate aggregators staple onto titles. Stripped before normalizeRole so
// "Data Analyst (m/f/d)", "Data Analyst - Remote" and "Data Analyst | Dublin"
// all collapse to the same (company, role) key.
const GENDER_TAG_RE = /\(\s*[mwfdx](?:\s*[\/|]\s*[mwfdx])+\s*\)/gi; // (m/f/d) (w/m/x) …
const PARENTHETICAL_NOISE_RE =
  /\(\s*(?:remote|hybrid|on[- ]?site|onsite|full[- ]?time|part[- ]?time|permanent|contract|temporary|maternity cover|fixed[- ]?term|\d+\s*%|h\/f|all genders?|any gender|d\/f\/m|f\/m\/d|m\/f|m\/w\/d)\s*\)/gi;
// A trailing clause after a separator: " - Remote", " | Dublin", " – Berlin (Hybrid)".
// A plain hyphen needs a space on one side, so "Pre-Sales" is one word. Only a
// work mode or a city is noise (canonicalizeRole checks which): any other clause
// says WHICH job it is ("Graduate Programme - Finance" / "- Marketing",
// "… - Italian Market" / "… - German Market", "- Internship").
const TRAILING_CLAUSE_RE = /^(.*\S)(?:\s+[-–—•·|/]\s*|-\s+|\s*[|–—•·/]\s*)([^-–—•·|/]+(?:\s\/\s[^-–—•·|/]+)*)$/;
const WORK_MODE_RE =
  /^(?:(?:fully |100% )?remote|hybrid|on[- ]?site|full[- ]?time|part[- ]?time|permanent|contract|temporary|relocation|visa sponsorship)$/i;

function stripTrailingNoise(title) {
  // "Full-time" / "On-site" / "Part-time" hold a hyphen the clause regex stops at.
  const mode = /^(.*\S)\s*(?:\s[-–—•·|/]|[|–—•·/])\s*((?:full|part)[- ]?time|on[- ]?site)\s*$/i.exec(title);
  if (mode) return mode[1];
  const m = TRAILING_CLAUSE_RE.exec(title.trim());
  if (!m) return title;
  const clause = m[2].trim();
  return WORK_MODE_RE.test(clause) || isCityPhrase(clause) ? m[1] : title;
}

// Req-id / job-id suffixes: "(JR0099)", "#12345", "- Req 12345", "Ref: ABC-123".
// A year in brackets is the cycle ("Internship (2031)"), not an id.
const REQ_ID_RE =
  /\s*(?:[#(]\s*(?!20\d\d\s*\)?\s*$)(?:jr|req|ref|id|r)?[-\s]?\d{3,}[a-z0-9-]*\s*\)?|\b(?:req|ref|job\s*id|requisition)\b[:#]?\s*[a-z]?\d{3,}[a-z0-9-]*)\s*$/i;

/**
 * Canonicalize a raw job title for (company, role) dedup. Strips the
 * boilerplate aggregators append, then defers to the system's normalizeRole
 * for the lowercase/whitespace pass. Conservative: if stripping would empty
 * the title, the un-stripped title is normalized instead (fail-open).
 */
export function canonicalizeRole(title) {
  if (!title) return normalizeRole(title || '');
  let t = String(title);
  t = t.replace(GENDER_TAG_RE, ' ');
  t = t.replace(PARENTHETICAL_NOISE_RE, ' ');
  // Strip req-ids and one trailing location/modality clause (each at most once
  // per pass; loop a couple of times to peel stacked suffixes like "… - Remote (m/f/d)").
  for (let i = 0; i < 3; i++) {
    const before = t;
    t = t.replace(REQ_ID_RE, '');
    t = t.replace(GENDER_TAG_RE, ' ');
    t = stripTrailingNoise(t);
    if (t === before) break;
  }
  const stripped = normalizeRole(t);
  return stripped || normalizeRole(title);
}

/**
 * Build the normalized dedup key for a (company, role) pair, matching the
 * scheme used by lib/dedup-index.mjs but applying the extra role
 * canonicalization first. Returns '' when either side is blank so callers can
 * choose to skip key-based dedup for malformed rows.
 */
export function companyRoleKey(company, role) {
  const c = normalizeCompany(company || '');
  const r = canonicalizeRole(role || '');
  if (!c || !r) return '';
  return `${c}\t${r}`;
}

/**
 * ATS-native identity: `<portal>:<posting id>` ('' when either is missing).
 * Stable across URL changes (tracking params, slug renames) where the
 * (company, role) key is not — and independent of the company string, so it
 * works for companies whose name has no usable key. A requisition id is NOT an
 * identity (reposts and multi-location roles share one); never pass it here.
 */
export function postingIdKey(portal, postingId) {
  const p = String(portal ?? '').trim().toLowerCase();
  const id = String(postingId ?? '').trim();
  return p && id ? `${p}:${id}` : '';
}

/**
 * The best identity key for a listing, with its kind:
 *   id  — ATS posting id (strongest)
 *   cr  — normalized (company, role)
 *   url — hash of the canonical URL (company or title unusable)
 * '' key when the listing has nothing to key on.
 */
export function listingIdentity({ portal, source, postingId, company, title, url } = {}) {
  const idKey = postingIdKey(portal ?? source, postingId);
  if (idKey) return { kind: 'id', key: idKey };
  const cr = companyRoleKey(company || '', title || '');
  if (cr) return { kind: 'cr', key: cr };
  const canon = canonicalizeUrl(url || '');
  if (canon) return { kind: 'url', key: createHash('sha256').update(canon).digest('hex').slice(0, 16) };
  return { kind: 'none', key: '' };
}

// ── Low-quality row guarding ────────────────────────────────────────────────

// Titles with no usable signal — aggregator placeholders, "apply" CTAs, etc.
const JUNK_TITLE_RE =
  /^(?:apply(?:\s*now)?|see\s+(?:job|details)|view\s+job|click\s+here|multiple\s+(?:positions|roles|openings)|various\s+roles?|n\/?a|tbd|unknown|job\s+opening|new\s+job|hiring|we'?re\s+hiring|open\s+position)$/i;
// Placeholder company strings aggregators emit when the employer is masked.
const JUNK_COMPANY_RE =
  /^(?:confidential|company\s*name|undisclosed|private|n\/?a|unknown|recruiter|staffing|agency|hidden|employer)$/i;

/**
 * True when a parsed posting carries no usable signal and should be kept OUT
 * of the pipeline (it still lands in scan-history as a raw record — we only
 * gate the human-facing inbox). Conservative: only flags clearly-empty or
 * placeholder titles/companies, never a real-looking role.
 *
 * @param {{title?: string, company?: string}} posting
 */
export function isLowQualityRow({ title = '', company = '' } = {}) {
  const t = String(title).replace(/\s+/g, ' ').trim();
  const c = String(company).replace(/\s+/g, ' ').trim();
  if (!t) return true; // a pipeline line with no title is untriageable
  if (JUNK_TITLE_RE.test(t)) return true;
  if (c && JUNK_COMPANY_RE.test(c)) return true;
  // Degenerate single-character / numeric-only titles.
  if (t.replace(/[^a-z0-9]/gi, '').length < 2) return true;
  return false;
}

/** Split a TSV body into non-empty data lines, dropping a leading header row. */
export function dataLines(text, { hasHeader = true } = {}) {
  if (!text) return [];
  const lines = text.split('\n');
  return (hasHeader ? lines.slice(1) : lines).filter((l) => l.trim());
}

/**
 * Index existing scan-history rows: a canonical-URL→rowIndex map (for re-seen
 * scan-date bumps) plus the set of normalized (company, role) keys already
 * present, and `companyRoleLocations`: per key, the place tokens its rows name
 * and when each was last seen (lib/location-identity.mjs; a row with no usable
 * location records ANY_LOCATION, so that key blocks every city).
 *
 * `rows` is the array of raw TSV data lines (no header). URLs are stored under
 * their canonical form so a re-seen posting whose URL only differs by a
 * tracking param still maps onto the existing row. `idToIndex` maps the
 * ATS-native `<portal>:<posting_id>` of rows that carry one (header-named
 * columns, `columns` = the file's header; old rows without ids are skipped).
 */
export function indexHistory(rows, columns = HISTORY_COLUMNS) {
  const urlToIndex = new Map();
  const companyRoleSeen = new Set();
  const companyRoleLocations = new Map();
  const idToIndex = new Map();
  rows.forEach((line, i) => {
    const cols = line.split('\t');
    const url = cols[COL_URL];
    if (url) urlToIndex.set(canonicalizeUrl(url), i);
    const key = companyRoleKey(cols[COL_COMPANY], cols[COL_TITLE]);
    // A skipped_* row (a dead web-search hit) never reached the pipeline: its
    // URL stays known, but it says nothing about a live posting of that role.
    if (key && !getCell(line, columns, 'status').startsWith('skipped_')) {
      companyRoleSeen.add(key);
      recordLocations(companyRoleLocations, key, rowLocationTokens(line, columns), lastSeenOn(line, columns));
    }
    const idKey = postingIdKey(getCell(line, columns, 'portal'), getCell(line, columns, 'posting_id'));
    if (idKey) idToIndex.set(idKey, i);
  });
  return { urlToIndex, companyRoleSeen, companyRoleLocations, idToIndex };
}

/** The last date a scan saw this row's posting (its first_seen when no scan date is recorded). */
export function lastSeenOn(line, columns = HISTORY_COLUMNS) {
  const dates = getCell(line, columns, 'scan_dates').split('|').filter(Boolean).sort();
  return dates.at(-1) || getCell(line, columns, 'first_seen');
}

/** Place tokens of a scan-history row: its `location` and `locations` cells together. */
export function rowLocationTokens(line, columns = HISTORY_COLUMNS) {
  return locationTokens([
    getCell(line, columns, 'location'),
    ...parseLocationsCell(getCell(line, columns, 'locations')),
  ]);
}

/** Append/refresh the scan_dates column (index 7) with `date`, idempotently. */
export function appendScanDate(row, date) {
  const cols = row.split('\t');
  if (cols.length < 8) {
    while (cols.length < 7) cols.push('');
    cols.push(date);
  } else {
    const existing = cols[7] || '';
    if (!existing.split('|').includes(date)) {
      cols[7] = existing ? `${existing}|${date}` : date;
    }
  }
  return cols.join('\t');
}

/**
 * Merge staging scan-history lines into existing rows.
 *
 * Dedup precedence per staging row:
 *   1. Known canonical URL → bump that row's scan_dates to `today` (re-seen).
 *   2. Known (company, role) — already in history or accepted this run, under
 *      a different URL → DROP as a cross-URL duplicate, unless the row names a
 *      city no earlier row of that key named (a multi-city programme posted
 *      city by city; an unknown location on either side is still a duplicate),
 *      or the known ones have been gone for `reopenAfterDays` (a yearly
 *      programme that opened again).
 *   3. Otherwise   → append as a new row.
 *
 * Pure: takes the current rows + staging lines, returns the new rows array
 * and counters. Does not touch the filesystem.
 *
 * `droppedDuplicateUrl` counts intra-batch tracking-param URL twins — the same
 * canonical URL appearing twice in ONE staging file (the first lands as a new
 * row, the rest as `updatedScanDates` re-seen bumps would double-count, so we
 * drop them outright instead). A canonical URL that matches a row already on
 * disk is a normal re-seen bump (`updatedScanDates`), not a twin.
 *
 * `prefilter(job)` is the admission gate's blacklist → title → language →
 * location verdict (lib/admission-gate.mjs, `{ok, stage}`); a staging row it
 * rejects is dropped before any dedup work and counted under `gateDrops`.
 * Its canonical URL goes in `rejectedUrls` so the pipeline pass can drop the
 * matching line too.
 *
 * @returns {{rows: string[], appended: number, updatedScanDates: number,
 *            droppedDuplicateRole: number, droppedDuplicateUrl: number,
 *            acceptedKeys: Set<string>, acceptedUrls: Set<string>, appendedUrls: Set<string>,
 *            gateDrops: Record<string, number>, rejectedUrls: Set<string>}}
 *
 * `acceptedUrls` holds CANONICAL urls (so the pipeline pass can compare against
 * the same canonical space). `appendedUrls` is the subset appended as new rows
 * (the pipeline pass lets those past its location-blind role check).
 */
export function mergeHistory(existingRows, stagingLines, today, { columns = HISTORY_COLUMNS, stagingColumns = columns, prefilter = null, reopenAfterDays = REOPEN_AFTER_DAYS } = {}) {
  const rows = existingRows.slice();
  const { urlToIndex, companyRoleSeen, companyRoleLocations, idToIndex } = indexHistory(rows, columns);

  let appended = 0;
  let updatedScanDates = 0;
  let droppedDuplicateRole = 0;
  let droppedDuplicateUrl = 0;
  const acceptedKeys = new Set();
  const acceptedUrls = new Set();
  // Canonical URLs first APPENDED this run, so a second tracking-param twin in
  // the same staging file is dropped rather than re-bumping the fresh row's
  // scan date (which would double-count it as "re-seen").
  const appendedUrls = new Set();
  const gateDrops = {};
  const rejectedUrls = new Set();

  // Fill the cells an older row lacks (dates, ids, locations) from a re-seen
  // staging row, never overwriting a value already there.
  const enrich = (idx, stagingRow) => {
    const patch = {};
    for (const c of ['posted_date', 'deadline', 'posting_id', 'req_id', 'locations']) {
      if (!getCell(rows[idx], columns, c) && getCell(stagingRow, columns, c)) patch[c] = getCell(stagingRow, columns, c);
    }
    if (Object.keys(patch).length) rows[idx] = setCells(rows[idx], columns, patch);
  };

  for (const rawLine of stagingLines) {
    const line = alignRow(rawLine, stagingColumns, columns);
    const cols = line.split('\t');
    const rawUrl = cols[COL_URL];
    if (!rawUrl) continue;
    const url = canonicalizeUrl(rawUrl);

    // 0. The admission gate (same chain scan.mjs runs).
    if (prefilter) {
      const verdict = prefilter({
        url: rawUrl,
        title: cols[COL_TITLE],
        company: cols[COL_COMPANY],
        location: getCell(line, columns, 'location'),
        locations: parseLocationsCell(getCell(line, columns, 'locations')),
        source: getCell(line, columns, 'portal'),
      });
      if (!verdict.ok) {
        gateDrops[verdict.stage] = (gateDrops[verdict.stage] || 0) + 1;
        rejectedUrls.add(url);
        continue;
      }
    }

    // 1a. Same canonical URL already appended earlier in this very batch
    //     (tracking-param twins) → drop without re-bumping.
    if (appendedUrls.has(url)) {
      droppedDuplicateUrl++;
      continue;
    }

    // 1b. Canonical URL already on disk → re-seen, bump scan date.
    if (urlToIndex.has(url)) {
      const idx = urlToIndex.get(url);
      rows[idx] = appendScanDate(rows[idx], today);
      enrich(idx, line);
      updatedScanDates++;
      acceptedUrls.add(url);
      continue;
    }

    // 1c. Same ATS-native posting id under a different URL → re-seen.
    const idKey = postingIdKey(getCell(line, columns, 'portal'), getCell(line, columns, 'posting_id'));
    if (idKey && idToIndex.has(idKey)) {
      const idx = idToIndex.get(idKey);
      rows[idx] = appendScanDate(rows[idx], today);
      enrich(idx, line);
      updatedScanDates++;
      acceptedUrls.add(url);
      continue;
    }

    // 2. Same (company, role) under a different URL → cross-URL duplicate.
    const key = companyRoleKey(cols[COL_COMPANY], cols[COL_TITLE]);
    const places = rowLocationTokens(line, columns);
    if (key && companyRoleSeen.has(key) && !isNewLocation(companyRoleLocations, key, places, { openedOn: today, reopenAfterDays })) {
      droppedDuplicateRole++;
      continue;
    }

    // 3. Genuinely new.
    urlToIndex.set(url, rows.length);
    if (idKey) idToIndex.set(idKey, rows.length);
    appendedUrls.add(url);
    if (key) {
      companyRoleSeen.add(key);
      recordLocations(companyRoleLocations, key, places, today);
      acceptedKeys.add(key);
    }
    rows.push(line);
    acceptedUrls.add(url);
    appended++;
  }

  return {
    rows,
    appended,
    updatedScanDates,
    droppedDuplicateRole,
    droppedDuplicateUrl,
    acceptedKeys,
    acceptedUrls,
    appendedUrls,
    gateDrops,
    rejectedUrls,
  };
}

// ── Live ATS-scanner dedup (scan.mjs) ───────────────────────────────────────
//
// scan.mjs hits Greenhouse/Ashby/Lever/Workday/SmartRecruiters directly and used
// to dedup with two *un-canonicalized* checks of its own:
//   • URLs by RAW string equality (so a tracking-param or redirect twin of a
//     URL already in history slipped through as "new"), and
//   • (company, role) by a bare `company.toLowerCase()::title.toLowerCase()` key
//     seeded ONLY from applications.md — so a role already discovered in
//     scan-history under a slightly different URL, or a `(m/f/d)` / trailing-
//     location title variant, was re-added on every scan.
//
// That left the highest-volume *canonical* source (the ATS scanner) on a weaker
// dedup standard than the JobSpy merge path, which already canonicalizes URLs
// (canonicalizeUrl) and roles (companyRoleKey → canonicalizeRole). The two
// helpers below let scan.mjs reuse the SAME canonical primitives so all three
// sourcing paths (ATS live, JobSpy staging, the merge) agree on what "already
// seen" means. Pure + unit-tested; scan.mjs keeps only the file IO.

/**
 * Seed the canonical "already seen" sets for the live ATS scanner from the
 * strings it can cheaply collect off disk:
 *   - `urls`: every URL already known (scan-history rows + pipeline + apps), and
 *   - `keys`: every (company, role) pair already known.
 *
 * URLs are stored under their CANONICAL form (canonicalizeUrl) so a re-seen
 * posting whose URL only differs by a tracking param / redirect wrapper still
 * matches. `historyRows` (raw scan-history TSV data lines) additionally
 * contribute their (company, role) keys via indexHistory — the bit scan.mjs
 * used to miss by reading company/role dedup from applications.md alone.
 *
 * @param {object} [opts]
 * @param {Iterable<string>} [opts.urls] raw URLs already seen anywhere
 * @param {string[]} [opts.historyRows] raw scan-history.tsv data lines (no header)
 * @param {Iterable<[string,string,string?,string?]>} [opts.companyRolePairs] extra
 *        `[company, role, location?, date?]` tuples (e.g. parsed from applications.md)
 * @param {string} [opts.today] the scan's date: a role last seen `reopenAfterDays`
 *        before it no longer blocks a new posting. Without it nothing goes stale.
 * @param {number} [opts.reopenAfterDays]
 * @returns {{seenUrls: Set<string>, seenKeys: Set<string>, seenIds: Set<string>,
 *            seenLocations: Map<string, Map<string, string>>, openedOn: string, reopenAfterDays: number}}
 *
 * `seenLocations` holds, per key, the place tokens history rows named and when
 * each was last seen. A pair
 * from `companyRolePairs` may carry its location as a third item; without one
 * it adds nothing to a key whose cities history already knows (so a new city of
 * a programme the user applied to still gets through), and a key known only
 * from such a pair records ANY_LOCATION and blocks every city.
 */
export function seedScanSeen({ urls = [], historyRows = [], companyRolePairs = [], historyColumns = HISTORY_COLUMNS, today = '', reopenAfterDays = REOPEN_AFTER_DAYS } = {}) {
  const seenUrls = new Set();
  const seenIds = new Set();
  for (const u of urls) {
    if (u) seenUrls.add(canonicalizeUrl(u));
  }
  const seenKeys = new Set();
  const seenLocations = new Map();
  // Scan-history rows contribute BOTH their canonical URLs (so a re-seen
  // posting maps back onto its row) and their (company, role) keys (the
  // cross-run safety net scan.mjs used to miss by reading role dedup from
  // applications.md alone). indexHistory canonicalizes URLs the same way.
  if (historyRows.length) {
    const { urlToIndex, companyRoleSeen, companyRoleLocations, idToIndex } = indexHistory(historyRows, historyColumns);
    for (const u of urlToIndex.keys()) seenUrls.add(u);
    for (const k of companyRoleSeen) seenKeys.add(k);
    for (const [k, places] of companyRoleLocations) seenLocations.set(k, places);
    for (const id of idToIndex.keys()) seenIds.add(id);
  }
  for (const [company, role, location, date] of companyRolePairs) {
    const key = companyRoleKey(company, role);
    if (key) {
      seenKeys.add(key);
      const places = locationTokens([location].filter(Boolean));
      if (places.size) recordLocations(seenLocations, key, places, date);
      else if (!seenLocations.has(key)) recordLocations(seenLocations, key, [ANY_LOCATION], date);
    }
  }
  return { seenUrls, seenKeys, seenIds, seenLocations, openedOn: today, reopenAfterDays };
}

/**
 * Decide what to do with one freshly-fetched ATS offer, applying the SAME
 * canonical dedup precedence the merge path uses:
 *
 *   1. canonical URL already seen     → 'duplicate-url'  (re-seen; bump scan_dates)
 *   2. ATS posting id already seen    → 'duplicate-id'   (same posting, new URL; re-seen)
 *   3. canonical (company, role) seen → 'duplicate-role' (cross-URL/boilerplate dup; skip),
 *      unless the offer names a city no earlier posting of that key named, or
 *      the earlier ones left their board `reopenAfterDays` before `openedOn`
 *      (`seenLocations`, see lib/location-identity.mjs). A key missing from
 *      `seenLocations` is always a duplicate, so without `seenLocations` this
 *      is the plain key check.
 *   4. otherwise                     → 'new'            (keep)
 *
 * Pure and side-effect-free. The caller owns mutation: on 'new' it should add
 * the returned `canonicalUrl` and `key` to the seen sets (and `places` to
 * `seenLocations` under `key`, via recordLocations) so later offers in the
 * same scan dedup against it (matching the previous intra-scan behaviour). The
 * returned `canonicalUrl` is also what the caller compares against the history
 * URL→index map to decide whether a 'duplicate-url' is a known-history re-seen
 * (bump scan_dates) versus a pipeline/apps URL it shouldn't touch.
 *
 * @param {{url?:string, company?:string, title?:string, source?:string, externalId?:string, postingId?:string, dedupKey?:string, location?:string, locations?:string[], extraLocations?:string[]}} offer
 * @param {{seenUrls:Set<string>, seenKeys:Set<string>, seenIds?:Set<string>, seenLocations?:Map<string, Map<string, string>>, openedOn?:string, reopenAfterDays?:number}} seen
 * @returns {{decision:'new'|'duplicate-url'|'duplicate-id'|'duplicate-role', canonicalUrl:string, key:string, idKey:string, places:Set<string>}}
 */
export function classifyScanOffer(offer, { seenUrls, seenKeys, seenIds = new Set(), seenLocations, openedOn = '', reopenAfterDays = REOPEN_AFTER_DAYS }) {
  const canonicalUrl = canonicalizeUrl(offer?.url || '');
  const key = companyRoleKey(offer?.company || '', offer?.title || '');
  // `dedupKey` is a provider's own identity key (scripts/providers); otherwise
  // `<source>:<externalId>`. `postingId` is the wave-1 name for `externalId`.
  const idKey = offer?.dedupKey || postingIdKey(offer?.source, offer?.externalId ?? offer?.postingId);
  const places = offerLocationTokens(offer);
  if (canonicalUrl && seenUrls.has(canonicalUrl)) {
    return { decision: 'duplicate-url', canonicalUrl, key, idKey, places };
  }
  // Same ATS posting id under a new URL (slug rename, changed tracking scheme).
  if (idKey && seenIds.has(idKey)) {
    return { decision: 'duplicate-id', canonicalUrl, key, idKey, places };
  }
  if (key && seenKeys.has(key) && !isNewLocation(seenLocations, key, places, { openedOn, reopenAfterDays })) {
    return { decision: 'duplicate-role', canonicalUrl, key, idKey, places };
  }
  return { decision: 'new', canonicalUrl, key, idKey, places };
}

/** Place tokens of a scanned offer: `location`, `locations` and `extraLocations` together. */
export function offerLocationTokens(offer) {
  return locationTokens([offer?.location, ...(offer?.locations || []), ...(offer?.extraLocations || [])]);
}

const PIPELINE_LINE_RE = /- \[[ x]\] (https?:\/\/\S+)(?:\s*\|\s*([^|]*?)\s*\|\s*(.*))?$/;

/** Parse a staging pipeline line `- [ ] URL | Company | Title`. */
export function parsePipelineLine(line) {
  const m = line.match(PIPELINE_LINE_RE);
  if (!m) return null;
  return {
    url: m[1],
    company: (m[2] || '').trim(),
    title: (m[3] || '').trim(),
  };
}

/**
 * Filter staging pipeline lines down to the ones worth appending.
 *
 * A line is dropped if:
 *   - its canonical URL is already in the pipeline/applications (or appeared
 *     earlier in this batch under a tracking-param twin), OR
 *   - its (company, role) key was already appended this run / already lives in
 *     scan-history (passed via `seenKeys`) — unless its canonical URL is in
 *     `appendedUrls`, the rows mergeHistory just appended as new (a pipeline
 *     line carries no location, so the history merge, which saw the row's
 *     city, has the final word on a multi-city repeat), OR
 *   - it's a low-quality row (no usable title / placeholder company) — these
 *     are kept out of the human-facing inbox.
 *
 * Pure: returns the lines to append and counters; no IO. Caller-provided
 * `seenUrls` may be raw URLs — they're canonicalized internally so the compare
 * happens in one consistent space.
 *
 * @returns {{toAppend: string[], appended: number, droppedUrl: number,
 *            droppedDuplicateRole: number, droppedLowQuality: number, droppedByGate: number}}
 */
export function filterPipelineLines(
  stagingLines,
  { seenUrls = new Set(), seenKeys = new Set(), prefilter = null, rejectedUrls = new Set(), appendedUrls = new Set() } = {}
) {
  const urlSeen = new Set([...seenUrls].map(canonicalizeUrl));
  const keySeen = new Set(seenKeys);
  const toAppend = [];
  let droppedUrl = 0;
  let droppedDuplicateRole = 0;
  let droppedLowQuality = 0;
  let droppedByGate = 0;

  for (const line of stagingLines) {
    const parsed = parsePipelineLine(line);
    if (!parsed) continue;
    const { url, company, title } = parsed;
    const canon = canonicalizeUrl(url);

    // The admission gate: a line whose history row it already rejected, or that
    // fails the chain on the fields a pipeline line carries (no location).
    if (rejectedUrls.has(canon) || (prefilter && !prefilter({ url, company, title }).ok)) {
      droppedByGate++;
      urlSeen.add(canon);
      continue;
    }

    if (urlSeen.has(canon)) {
      droppedUrl++;
      continue;
    }
    if (isLowQualityRow({ title, company })) {
      droppedLowQuality++;
      urlSeen.add(canon); // don't let a twin of this junk slip through later
      continue;
    }
    const key = companyRoleKey(company, title);
    if (key && keySeen.has(key) && !appendedUrls.has(canon)) {
      droppedDuplicateRole++;
      continue;
    }

    toAppend.push(line);
    urlSeen.add(canon);
    if (key) keySeen.add(key);
  }

  return {
    toAppend,
    appended: toAppend.length,
    droppedUrl,
    droppedDuplicateRole,
    droppedLowQuality,
    droppedByGate,
  };
}

/**
 * Index scan-history text once for many date lookups. Returns
 * `lookup({ url, company, role })` with the same answer as
 * `lookupListingDates(text, q)`: the first row whose canonical URL matches,
 * else the first row with the normalized (company, role) key, else null.
 * The app asks for every application and evaluated listing at once, so it
 * parses the file one time instead of once per listing.
 *
 * @param {string} text scan-history.tsv content
 */
export function indexListingDates(text) {
  const { columns, rows } = parseHistoryFile(text);
  const byUrl = new Map();
  const byKey = new Map();
  for (const row of rows) {
    const rowUrl = getCell(row, columns, 'url');
    const hit = {
      url: rowUrl,
      deadline: getCell(row, columns, 'deadline') || null,
      postedDate: getCell(row, columns, 'posted_date') || null,
      firstSeen: getCell(row, columns, 'first_seen') || null,
    };
    const dated = { ...hit, display: pickDisplayDate(hit) };
    const canon = rowUrl ? canonicalizeUrl(rowUrl) : '';
    if (canon && !byUrl.has(canon)) byUrl.set(canon, dated);
    const key = companyRoleKey(getCell(row, columns, 'company'), getCell(row, columns, 'title'));
    if (key && !byKey.has(key)) byKey.set(key, dated);
  }
  return ({ url, company, role } = {}) => {
    const matchUrl = url ? canonicalizeUrl(url) : '';
    if (matchUrl && byUrl.has(matchUrl)) return byUrl.get(matchUrl);
    const matchKey = company && role ? companyRoleKey(company, role) : '';
    return (matchKey && byKey.get(matchKey)) || null;
  };
}

/**
 * Find a listing's dates in scan-history text. Match order: canonical URL, then
 * the normalized (company, role) key. Returns null when the listing is unknown.
 *
 * Intended for consumers that only hold an application row (company, role,
 * report URL) and need "deadline, else posted date, else scan date". For many
 * lookups against one file, use `indexListingDates`.
 *
 * @param {string} text scan-history.tsv content
 * @param {{url?:string, company?:string, role?:string}} q
 */
export function lookupListingDates(text, q = {}) {
  return indexListingDates(text)(q);
}
