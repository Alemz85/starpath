// listing-decisions.mjs — what the user already decided about a listing.
//
// data/scouting.md is an inventory: its rows never change when the user
// applies, gets rejected or discards the listing. Every surface that turns
// scouting rows into advice (deadlines, daily brief, referral paths) has to
// look the listing up in data/applications.md and data/discarded.tsv first.
//
// A scouting row and an application are the same listing when, in order:
//   1. the scouting hint says PROMOTED-<application number>, or the
//      application's notes say "Promoted from scouting #<row number>";
//   2. both rows link the same report file;
//   3. scouting-identity.mjs says so (posting id, else company + role with no
//      differing city). A similar title alone never matches.
//
// A mark in discarded.tsv (company, role, date[, url]) covers the same posting
// URL, evaluations of that company + role dated on or before the mark, and so
// every later re-evaluation of their URLs. A later posting with another URL is
// a new listing. Same rule as frontend/src/lib/listingMarks.ts.
//
// Pure: file contents in, answers out. Unit-tested in listing-decisions.test.mjs.

import { parseAppRow, normalizeStatus } from './tracker-core.mjs';
import { applicationKey, applicationKeyAliases } from './application-key.mjs';
import { parseScoreHistory } from './targeting-core.mjs';
import { compareListing, indexScoreHistory, postingKey, resolveIdentity } from './scouting-identity.mjs';

/** Statuses that mean the application went out and is still open. */
const SENT = new Set(['Applied', 'Responded', 'Interview', 'Offer']);
/** Statuses that end it, whoever ended it. */
const CLOSED = new Set(['Rejected', 'Discarded', 'SKIP']);

/** 'sent' | 'closed' | 'open' for an applications.md status cell. */
export function decisionForStatus(status) {
  const canonical = normalizeStatus(status).status;
  if (SENT.has(canonical)) return 'sent';
  if (CLOSED.has(canonical)) return 'closed';
  return 'open';
}

/** Rows of a marks file (discarded.tsv / hidden.tsv); `url` is '' in three-column files. */
export function parseMarks(tsv) {
  const out = [];
  for (const line of String(tsv ?? '').split(/\r?\n/)) {
    const [company = '', role = '', date = '', url = ''] = line.split('\t').map((c) => c.trim());
    if (!company || !role || (company === 'company' && role === 'role')) continue;
    out.push({ company, role, date, url });
  }
  return out;
}

const day = (d) => String(d ?? '').trim().slice(0, 10);

/** Does one mark cover one listing ({ company, role, date?, url? | key? })? */
export function markCovers(mark, listing) {
  const key = listing.key || postingKey(listing.url);
  const markKey = postingKey(mark.url);
  if (key && markKey && key === markKey) return true;
  const k = applicationKey(mark.company, mark.role);
  if (!k || !applicationKeyAliases(listing.company, listing.role).includes(k)) return false;
  // No date on either side leaves only the name to go by.
  return !mark.date || day(listing.date) <= day(mark.date);
}

const reportPath = (cell) => /\]\(([^)]+)\)/.exec(String(cell ?? ''))?.[1]?.trim() ?? '';

/**
 * @param {object} input  raw file contents, any of them '' or null
 *   - applications  data/applications.md
 *   - discarded     data/discarded.tsv
 *   - history       data/score-history.tsv (posting URLs and cities)
 * @returns {(row) => { state: 'sent'|'closed'|'open'|null, app: object|null }}
 *   for a scouting row (parseScoutingRow): null = nothing decided yet.
 */
export function listingDecisions({ applications = '', discarded = '', history = '' } = {}) {
  const index = indexScoreHistory(history);
  const marks = parseMarks(discarded);
  // Posting URLs a mark reaches through the evaluations it covers.
  const markedKeys = new Set(marks.map((m) => postingKey(m.url)));
  if (marks.length) {
    for (const r of parseScoreHistory(history)) if (marks.some((m) => markCovers(m, r))) markedKeys.add(postingKey(r.url));
  }
  markedKeys.delete('');
  const apps = String(applications ?? '').split('\n').map(parseAppRow).filter(Boolean).map((app) => ({
    app,
    // No `num`: application and scouting rows are numbered separately.
    identity: { company: app.company, role: app.role, identity: resolveIdentity(app, { history: index }) },
    path: reportPath(app.report),
    from: Number(/promoted from scouting #(\d+)/i.exec(app.notes)?.[1] ?? 0),
  }));

  return (row) => {
    const identity = resolveIdentity(row, { history: index });
    const promoted = Number(/^PROMOTED-(\d+)/i.exec(row.hint ?? '')?.[1] ?? 0);
    const path = reportPath(row.report);
    const sameCompany = (a) => applicationKey(a.app.company, 'x') === applicationKey(row.company, 'x');
    const linked = apps.find((a) => sameCompany(a) &&
      ((promoted && a.app.num === promoted) || (a.from && a.from === row.num) || (path && a.path === path)));
    let hit = linked ?? null;
    if (!hit) {
      const same = apps.filter((a) => compareListing({ company: row.company, role: row.role, identity }, a.identity).verdict === 'same');
      // Two applications to one listing: the latest one is the decision.
      same.sort((a, b) => (day(a.app.date) < day(b.app.date) ? 1 : -1));
      hit = same[0] ?? null;
    }
    if (hit) return { state: decisionForStatus(hit.app.status), app: hit.app };
    if (markedKeys.has(identity.key) || marks.some((m) => markCovers(m, { ...row, key: identity.key }))) return { state: 'closed', app: null };
    return { state: null, app: null };
  };
}
