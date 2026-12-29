// listing-identity-io.mjs — the file reads behind lib/scouting-identity.mjs,
// shared by merge-scouting.mjs and merge-tracker.mjs.
//
// A tracker row's identity comes from the header of the report it links
// (`**URL:**`, `**Location:**`, `**Date:**`) and from data/score-history.tsv.
// This module reads those files for a tracker root; the pure matching rules
// stay in scouting-identity.mjs.

import { existsSync, readFileSync, openSync, readSync, closeSync } from 'fs';
import { join } from 'path';
import { reportLinkTarget, normalizeReportPath } from './report-link.mjs';
import { parseReportHeader, indexScoreHistory, resolveIdentity } from './scouting-identity.mjs';

/**
 * Identity reads for the tracker tree at `root`.
 * → { reportPath, reportHeader, history, identityOf }
 *   reportPath(cell)    the link target of a `[n](reports/…md)` cell, or null
 *   reportHeader(cell)  parseReportHeader() of the linked report, or null; reads
 *                       only the first 8 KB, never throws, never leaves reports/
 *   history             indexScoreHistory() of data/score-history.tsv (empty Map when missing)
 *   identityOf(row, additionPath, { anyDate })
 *                       resolveIdentity() for an existing row, cached per row. When
 *                       the row links the addition's own report path, that file may
 *                       now hold the incoming listing (reports are named
 *                       `{Company} - {Role}.md`), so its header is ignored.
 *                       `anyDate` is for applications.md rows (see resolveIdentity).
 *   setIdentity(row, identity)  a row this run rewrote takes the addition's identity
 */
export function identityReader(root, { warn = console.warn } = {}) {
  const headerCache = new Map();
  const reportPath = (cell) => reportLinkTarget(cell);

  function reportHeader(cell) {
    const target = reportPath(cell);
    if (!target) return null;
    const rel = normalizeReportPath(target);
    if (!rel.startsWith('reports/') || rel.split('/').includes('..')) return null;
    if (headerCache.has(rel)) return headerCache.get(rel);
    let header = null;
    let fd;
    try {
      fd = openSync(join(root, rel), 'r');
      const buf = Buffer.alloc(8192);
      const n = readSync(fd, buf, 0, buf.length, 0);
      header = parseReportHeader(buf.subarray(0, n).toString('utf-8'));
    } catch {
      header = null;
    } finally {
      if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ }
    }
    headerCache.set(rel, header);
    return header;
  }

  let history;
  const file = join(root, 'data/score-history.tsv');
  try {
    history = existsSync(file) ? indexScoreHistory(readFileSync(file, 'utf-8')) : new Map();
  } catch (e) {
    warn(`⚠️  Could not read data/score-history.tsv (${e.message}); matching on report headers only`);
    history = new Map();
  }

  const rowIdentity = new Map();
  const pinned = new Set();
  function identityOf(row, additionPath, { anyDate = false } = {}) {
    if (pinned.has(row)) return rowIdentity.get(row);
    if (additionPath && reportPath(row.report) === additionPath) return resolveIdentity(row, { report: null, history, anyDate });
    if (!rowIdentity.has(row)) rowIdentity.set(row, resolveIdentity(row, { report: reportHeader(row.report), history, anyDate }));
    return rowIdentity.get(row);
  }
  function setIdentity(row, identity) {
    rowIdentity.set(row, identity);
    pinned.add(row);
  }
  return { reportPath, reportHeader, history, identityOf, setIdentity };
}
