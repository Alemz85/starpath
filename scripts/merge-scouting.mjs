#!/usr/bin/env node
/**
 * merge-scouting.mjs — Merge batch scouting additions into data/scouting.md
 *
 * Sibling of merge-tracker.mjs. Scouting hits are landscape-mapping inventory,
 * not active applications, so they live in data/scouting.md with a different
 * column shape (docs/scoring-v2.md §8.2):
 *
 *   # | Date | Company | Role | Match | Ease | Tier | Eligibility | Report | Deadline | Promotion Hint | Notes
 *
 * TSV input format (12 tab-separated columns, written by modes/scouting.md):
 *
 *   num\tdate\tcompany\trole\tmatch\tease\ttier\teligibility\treport\tdeadline\tpromotion_hint\tnotes
 *
 * Match/Ease are numbers (no "/10"), or "—" for a Blocked (red-eligibility)
 * listing. The v1 10/11-column forms are retired — v1 data was archived, so
 * they are rejected with a warning rather than converted.
 *
 * Identity (lib/scouting-identity.mjs): an addition updates a row only when
 * it is the SAME listing — same posting id / URL (from the report header's
 * **URL:**, else data/score-history.tsv), or the same company and row number,
 * or, when neither side has a URL, the same company + role (boilerplate
 * dropped) + city. A different URL or city makes it a new row; a similar
 * title alone never overwrites a row: the addition gets its own row and a
 * warning names both rows so a person can dedup by hand.
 * Re-evaluation: a newer evaluation of the same listing REPLACES the old row
 * (the score is point-in-time, not a high-water mark); the note records
 * "Re-eval (M a→b, E c→d)". An addition dated before the existing row is
 * skipped as stale. A PROMOTED-n hint is preserved.
 *
 * Applications refresh: when a merged listing is already in
 * data/applications.md, that row's Score cell becomes the new `M.. E..` and
 * its Report link the new report, so an applied role never keeps a stale score
 * after a re-evaluation. The row must be the same listing by the identity rule
 * above; the same title in another city is left alone.
 *
 * Rejected lines: a line that cannot be read (bad score, bad eligibility, too
 * few columns) is kept in scouting-additions/rejected/, never archived as
 * merged, and named at the end of the run. The exit code stays 0 on purpose:
 * batch-runner.sh runs under `set -e`, so a non-zero exit would skip the other
 * merge, the pipeline tick and the health check. verify-pipeline.mjs warns
 * while rejected/ holds a file.
 *
 * Row numbers: a TSV's own number stands when it is free and either above the
 * current max or reserved (scripts/reserve-report-num.mjs); otherwise max + 1.
 * Merged numbers are released from the reservation folder.
 *
 * Write safety: runs under the scouting.md lock, and takes the
 * applications.md lock around the refresh (always in that order: scouting,
 * then applications). Both files are replaced atomically through their
 * profile links (lib/dir-lock.mjs, lib/write-file-atomic.mjs).
 *
 * Parsing/normalization lives in lib/scouting-core.mjs (pure + unit-tested);
 * this script owns the file I/O and merge orchestration.
 *
 * Run: node career-ops/merge-scouting.mjs [--dry-run] [--verify]
 */

import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, appendFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import {
  companyKey,
  normalizeRoleForIndex,
  isV2ScoutingHeader,
  parseScoutingRow,
  parseScoutingTsv,
  formatScoutingRow,
  shouldReplaceScoutingRow,
  buildReEvalRow,
  reEvalNote,
} from './lib/scouting-core.mjs';
import { SCOUTING_SCAFFOLD } from './lib/profile-core.mjs';
import { refreshApplicationRows } from './lib/tracker-core.mjs';
import { acquireLockSync, lockPathFor, withLockSync } from './lib/dir-lock.mjs';
import { writeFileAtomic } from './lib/write-file-atomic.mjs';
import { isReserved, pickEntryNum, releaseNum } from './lib/report-nums.mjs';
import { resolveIdentity, findSameListing } from './lib/scouting-identity.mjs';
import { identityReader } from './lib/listing-identity-io.mjs';
import { archiveAdditions, readAdditionLines, rejectedReport } from './lib/addition-files.mjs';

const CAREER_OPS = process.env.CAREER_OPS_ROOT || dirname(dirname(fileURLToPath(import.meta.url)));
const SCOUTING_FILE = join(CAREER_OPS, 'data/scouting.md');
const APPLICATIONS_FILE = join(CAREER_OPS, 'data/applications.md');
const DEDUP_INDEX_FILE = join(CAREER_OPS, 'data/dedup-index.tsv');
const DEDUP_INDEX_HEADER = 'company_normalized\trole_normalized\tlast_seen_date';
const ADDITIONS_DIR = join(CAREER_OPS, 'batch/scouting-additions');
const DRY_RUN = process.argv.includes('--dry-run');
const VERIFY = process.argv.includes('--verify');

// Report headers + score-history, for telling listings apart (lib/listing-identity-io.mjs).
const ids = identityReader(CAREER_OPS);
const reportPath = ids.reportPath;
const reportHeader = ids.reportHeader;

function appendDedupIndex(company, role, date) {
  if (DRY_RUN) return;
  const row = `${companyKey(company)}\t${normalizeRoleForIndex(role)}\t${date}\n`;
  if (!existsSync(DEDUP_INDEX_FILE)) {
    writeFileSync(DEDUP_INDEX_FILE, DEDUP_INDEX_HEADER + '\n' + row);
  } else {
    appendFileSync(DEDUP_INDEX_FILE, row);
  }
}

mkdirSync(join(CAREER_OPS, 'data'), { recursive: true });
mkdirSync(ADDITIONS_DIR, { recursive: true });

// ---- Main ----

// Hold the scouting lock from the read to the write (released on every exit).
if (!DRY_RUN) {
  const lock = acquireLockSync(lockPathFor(SCOUTING_FILE), { label: 'merge-scouting', timeoutMs: 60_000 });
  process.on('exit', () => lock.release());
}

if (!existsSync(SCOUTING_FILE)) {
  console.log('No data/scouting.md found. Creating from scratch.');
  // Canonical scaffold is single-sourced in lib/profile-core.mjs so profile
  // creation (scripts/profile.mjs) and this merge always agree on the header.
  writeFileAtomic(SCOUTING_FILE, SCOUTING_SCAFFOLD);
}

const fileContent = readFileSync(SCOUTING_FILE, 'utf-8');
const fileLines = fileContent.split('\n');

// Fail closed on a v1 table: appending 12-column rows under an 11-column
// header would corrupt the file. v1 data is archived (data/archive/scoring-v1/).
const headerLine = fileLines.find(l => /^\|\s*#\s*\|/.test(l));
if (headerLine && !isV2ScoutingHeader(headerLine)) {
  console.error('❌ data/scouting.md has a pre-v2 header (Score/Tier/CF-AF). Archive it and recreate it with the v2 12-column header (Match/Ease/Tier/Eligibility) — see docs/scoring-v2.md §8.2.');
  process.exit(1);
}
const existing = [];
const takenNums = new Set();
let maxNum = 0;

for (const line of fileLines) {
  if (line.startsWith('|') && !line.includes('---') && !/^\|\s*#\s*\|/.test(line)) {
    const e = parseScoutingRow(line);
    if (e) {
      existing.push(e);
      takenNums.add(e.num);
      if (e.num > maxNum) maxNum = e.num;
    }
  }
}

console.log(`📊 Existing: ${existing.length} scouting entries, max #${maxNum}`);

if (!existsSync(ADDITIONS_DIR)) {
  console.log('No scouting-additions directory found.');
  process.exit(0);
}

const tsvFiles = readdirSync(ADDITIONS_DIR).filter(f => f.endsWith('.tsv'));
if (tsvFiles.length === 0) {
  console.log('✅ No pending scouting additions to merge.');
  process.exit(0);
}

tsvFiles.sort((a, b) => {
  const numA = parseInt(a.replace(/\D/g, '')) || 0;
  const numB = parseInt(b.replace(/\D/g, '')) || 0;
  return numA - numB;
});

console.log(`📥 Found ${tsvFiles.length} pending scouting additions`);

let added = 0;
let updated = 0;
let skipped = 0;
const newRows = [];
const mergedNums = []; // TSV numbers to release from the reservation folder
const merged = []; // every addition that landed (added or updated), for the applications refresh
const history = ids.history;
const identityOf = ids.identityOf;
const rowLabel = (e) => `#${e.num} ${e.company} — ${e.role} (${e.date})`;
// Additions split off as a different listing from a same-company look-alike
// are kept out of the applications refresh: with no URL, only the company and
// role would be left to match an application on.
const noRefresh = new Set();
const promotedNum = (hint) => { const m = /^PROMOTED-(\d+)/i.exec(String(hint ?? '')); return m ? Number(m[1]) : undefined; };

// A file holds one addition per line: one per listing from a batch worker, or
// a whole run's rows from an app run that scored many listings at once.
const additionLines = readAdditionLines(ADDITIONS_DIR, tsvFiles);
const rejected = []; // lines that could not be read, kept in rejected/

for (const item of additionLines) {
  let reason = 'could not be read';
  const addition = parseScoutingTsv(item.line, item.label, (m) => { reason = m.replace(/^⚠️\s*/, ''); console.warn(m); });
  if (!addition) { rejected.push({ ...item, item, reason }); continue; }
  mergedNums.push(addition.num);

  // Update a row only when this is the SAME listing: same posting URL / id,
  // else same company + row number, else (no URL on a side) same company +
  // role + city. A number is only evidence within one company: parallel
  // workers once picked the same next number for two listings.
  const path = reportPath(addition.report);
  const additionIdentity = resolveIdentity(addition, { report: reportHeader(addition.report), history });
  const candidates = existing.map((e) => ({ num: e.num, company: e.company, role: e.role, date: e.date, identity: identityOf(e, path), entry: e }));
  const found = findSameListing({ ...addition, identity: additionIdentity }, candidates);
  const dup = found.row ? found.row.entry : null;

  if (dup) {
    if (shouldReplaceScoutingRow(dup, addition)) {
      console.log(`🔄 Update: #${dup.num} ${addition.company} — ${addition.role} (${reEvalNote(dup, addition).replace(/^Re-eval /, '')})`);
      const idx = fileLines.indexOf(dup.raw);
      if (idx >= 0) {
        const newLine = formatScoutingRow(buildReEvalRow(dup, addition));
        fileLines[idx] = newLine;
        Object.assign(dup, parseScoutingRow(newLine)); // keep `existing` in sync for later additions in this batch
        ids.setIdentity(dup, additionIdentity);
        updated++;
        merged.push({ ...addition, scoutingNum: dup.num, identity: additionIdentity, appNum: promotedNum(dup.hint) });
        appendDedupIndex(addition.company, addition.role, addition.date);
      }
    } else {
      console.log(`⏭️  Skip: ${addition.company} — ${addition.role} (existing #${dup.num} dated ${dup.date} is newer than ${addition.date})`);
      skipped++;
    }
  } else {
    const entryNum = pickEntryNum({ wanted: addition.num, taken: takenNums, maxNum, reserved: isReserved(SCOUTING_FILE, addition.num) });
    takenNums.add(entryNum);
    if (entryNum > maxNum) maxNum = entryNum;
    // The report link's text is the row's own number, even when the row is renumbered.
    const report = /^\[\d+\]/.test(addition.report) ? addition.report.replace(/^\[\d+\]/, `[${entryNum}]`) : addition.report;
    newRows.push(formatScoutingRow({ ...addition, num: entryNum, report }));
    added++;
    const entry = { ...addition, report, scoutingNum: entryNum, identity: additionIdentity };
    merged.push(entry);
    console.log(`➕ Add #${entryNum}: ${addition.company} — ${addition.role} (M ${addition.match} · E ${addition.ease}, ${addition.tier}, ${addition.eligibility.split(':')[0]})`);
    for (const c of found.conflicts) {
      const prefix = c.verdict === 'ambiguous' ? '⚠️  Possible duplicate' : 'ℹ️  Kept apart';
      console.warn(`${prefix}: new #${entryNum} ${addition.company} — ${addition.role} (${addition.date}) vs existing ${rowLabel(c.row.entry)}: ${c.reason}.` +
        (c.verdict === 'ambiguous' ? ' Added as its own row; if they are one listing, delete the extra row in data/scouting.md and run node scripts/rebuild-dedup-index.mjs.' : ''));
    }
    if (found.conflicts.length > 0) noRefresh.add(entry);
    appendDedupIndex(addition.company, addition.role, addition.date);
  }
}

if (newRows.length > 0) {
  let insertIdx = -1;
  for (let i = 0; i < fileLines.length; i++) {
    if (fileLines[i].includes('---') && fileLines[i].startsWith('|')) {
      insertIdx = i + 1;
      break;
    }
  }
  if (insertIdx === -1) {
    console.error("❌ Error: Could not find table header separator line (|---|) in markdown file.");
    process.exit(1);
  }
  fileLines.splice(insertIdx, 0, ...newRows);
}

// Refresh any application row for a listing that was just re-scored.
let refreshed = 0;
if (merged.length > 0 && existsSync(APPLICATIONS_FILE)) withLockSync(lockPathFor(APPLICATIONS_FILE), () => {
  const appLines = readFileSync(APPLICATIONS_FILE, 'utf-8').split('\n');
  for (const a of merged.filter((m) => noRefresh.has(m))) {
    console.log(`ℹ️  applications.md not refreshed from new #${a.scoutingNum} ${a.company} — ${a.role}: it is a different listing from a look-alike scouting row`);
  }
  const updates = merged.filter((m) => !noRefresh.has(m)).map(a => ({
    company: a.company, role: a.role,
    match: Number.parseFloat(a.match), ease: Number.parseFloat(a.ease),
    report: a.report, scoutingNum: a.scoutingNum, identity: a.identity, appNum: a.appNum,
  }));
  const { lines, changed, matched, unsure } = refreshApplicationRows(appLines, updates, {
    identityOf: (row, u) => ids.identityOf(row, reportPath(u.report), { anyDate: true }),
  });
  for (const u of unsure) console.log(`ℹ️  applications.md #${u.num} ${u.company} — ${u.role} not refreshed from scouting #${u.update.scoutingNum}: ${u.reason}`);
  for (const c of changed) console.log(`📝 applications.md #${c.num} ${c.company} — ${c.role}: ${c.from} → ${c.to}`);
  refreshed = changed.length;
  if (refreshed > 0 && !DRY_RUN) writeFileAtomic(APPLICATIONS_FILE, lines.join('\n'));

  // A listing that is already an application is not a "READY to apply" scouting
  // hit: point its scouting row at the application instead (PROMOTED-n).
  for (const { num, update } of matched) {
    for (let i = 0; i < fileLines.length; i++) {
      const e = parseScoutingRow(fileLines[i]);
      // Only the row this addition landed in: a same-titled row for another
      // city or posting is a different listing, not this application.
      if (!e || e.num !== update.scoutingNum || companyKey(e.company) !== companyKey(update.company) || e.role !== update.role) continue;
      const hint = `PROMOTED-${num}`;
      if (e.hint !== hint) fileLines[i] = formatScoutingRow({ ...e, hint });
    }
  }
}, { label: 'merge-scouting refresh', timeoutMs: 60_000 });

if (!DRY_RUN) {
  writeFileAtomic(SCOUTING_FILE, fileLines.join('\n'));
  const moved = archiveAdditions(ADDITIONS_DIR, tsvFiles, additionLines, rejected.map((x) => x.item));
  for (const n of mergedNums) releaseNum(SCOUTING_FILE, n);
  console.log(`\n✅ Moved ${moved.merged} TSVs to merged/${moved.rejected ? `, ${moved.rejected} to rejected/` : ''}`);
}

console.log(`\n📊 Summary: +${added} added, 🔄${updated} updated, ⏭️${skipped} skipped, ❌${rejected.length} rejected, 📝${refreshed} application row(s) refreshed`);
for (const l of rejectedReport(rejected, 'batch/scouting-additions')) console.warn(l);
if (DRY_RUN) console.log('(dry-run — no changes written)');

if (VERIFY && !DRY_RUN) {
  console.log('\n--- Running verification ---');
  try {
    execFileSync('node', [fileURLToPath(new URL('./verify-pipeline.mjs', import.meta.url))], { stdio: 'inherit' });
  } catch (e) {
    process.exit(1);
  }
}
