/**
 * merge-staging-core.test.mjs — suite for the pure JobSpy staging→canonical
 * merge math extracted from merge-scan-staging.mjs.
 *
 * Run: node --test scripts/lib/merge-staging-core.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_HEADER,
  companyRoleKey,
  canonicalizeUrl,
  canonicalizeRole,
  isLowQualityRow,
  dataLines,
  indexHistory,
  appendScanDate,
  mergeHistory,
  parsePipelineLine,
  filterPipelineLines,
  seedScanSeen,
  classifyScanOffer,
} from './merge-staging-core.mjs';

// scan-history.tsv: url, first_seen, portal, title, company, location, status, scan_dates
const row = (url, title, company, scanDates = '2026-06-01') =>
  [url, '2026-06-01', 'jobspy-indeed', title, company, 'Dublin', 'added', scanDates].join('\t');

// ── companyRoleKey ─────────────────────────────────────────────────────────
test('companyRoleKey normalizes company (strip punctuation) and role (collapse ws)', () => {
  assert.equal(companyRoleKey('Acme Corp.', 'Data  Analyst'), 'acmecorp\tdata analyst');
  assert.equal(companyRoleKey('ACME corp', 'data analyst'), 'acmecorp\tdata analyst');
});

test('companyRoleKey collapses spacing/punctuation variants to one key', () => {
  assert.equal(
    companyRoleKey('Acme, Inc.', 'Data Analyst'),
    companyRoleKey('acme inc', 'DATA   ANALYST')
  );
});

test('companyRoleKey returns empty string when either side is blank', () => {
  assert.equal(companyRoleKey('', 'Analyst'), '');
  assert.equal(companyRoleKey('Acme', ''), '');
  assert.equal(companyRoleKey('   ', 'Analyst'), '', 'whitespace-only company normalizes empty');
});

// ── dataLines ──────────────────────────────────────────────────────────────
test('dataLines drops the header and blank lines by default', () => {
  const text = `${HISTORY_HEADER}\n${row('u1', 'Analyst', 'Acme')}\n\n${row('u2', 'Engineer', 'Globex')}\n`;
  const lines = dataLines(text);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('u1'));
});

test('dataLines with hasHeader:false keeps every non-blank line', () => {
  assert.deepEqual(dataLines('a\nb\n\n', { hasHeader: false }), ['a', 'b']);
});

test('dataLines tolerates empty/undefined input', () => {
  assert.deepEqual(dataLines(''), []);
  assert.deepEqual(dataLines(undefined), []);
});

// ── indexHistory ───────────────────────────────────────────────────────────
test('indexHistory maps URLs to row indices and collects company/role keys', () => {
  const rows = [row('u1', 'Analyst', 'Acme'), row('u2', 'Engineer', 'Globex')];
  const { urlToIndex, companyRoleSeen } = indexHistory(rows);
  assert.equal(urlToIndex.get('u1'), 0);
  assert.equal(urlToIndex.get('u2'), 1);
  assert.ok(companyRoleSeen.has('acme\tanalyst'));
  assert.ok(companyRoleSeen.has('globex\tengineer'));
});

// ── appendScanDate ─────────────────────────────────────────────────────────
test('appendScanDate appends a new date to the scan_dates column', () => {
  const updated = appendScanDate(row('u1', 'Analyst', 'Acme', '2026-06-01'), '2026-06-10');
  assert.equal(updated.split('\t')[7], '2026-06-01|2026-06-10');
});

test('appendScanDate is idempotent for a date already present', () => {
  const updated = appendScanDate(row('u1', 'Analyst', 'Acme', '2026-06-01'), '2026-06-01');
  assert.equal(updated.split('\t')[7], '2026-06-01');
});

test('appendScanDate pads short rows up to the scan_dates column', () => {
  const short = ['u1', '2026-06-01', 'jobspy', 'Analyst', 'Acme'].join('\t');
  const updated = appendScanDate(short, '2026-06-10').split('\t');
  assert.equal(updated.length, 8);
  assert.equal(updated[7], '2026-06-10');
});

// ── mergeHistory: the core dedup behavior ──────────────────────────────────
test('mergeHistory appends a genuinely new row', () => {
  const existing = [row('u1', 'Analyst', 'Acme')];
  const staging = [row('u2', 'Engineer', 'Globex')];
  const r = mergeHistory(existing, staging, '2026-06-10');
  assert.equal(r.appended, 1);
  assert.equal(r.rows.length, 2);
  assert.ok(r.acceptedKeys.has('globex\tengineer'));
});

test('mergeHistory bumps scan_dates for a known URL (re-seen)', () => {
  const existing = [row('u1', 'Analyst', 'Acme', '2026-06-01')];
  const staging = [row('u1', 'Analyst', 'Acme')];
  const r = mergeHistory(existing, staging, '2026-06-10');
  assert.equal(r.updatedScanDates, 1);
  assert.equal(r.appended, 0);
  assert.equal(r.rows[0].split('\t')[7], '2026-06-01|2026-06-10');
});

test('mergeHistory DROPS the same (company, role) under a different URL', () => {
  // The whole point: Acme/Analyst already in history under u1; the aggregator
  // surfaces it again under a fresh Google redirect URL u2 → must be dropped.
  const existing = [row('u1', 'Analyst', 'Acme')];
  const staging = [row('https://google.com/redirect?x=2', 'Analyst', 'Acme')];
  const r = mergeHistory(existing, staging, '2026-06-10');
  assert.equal(r.appended, 0, 'no new row appended');
  assert.equal(r.droppedDuplicateRole, 1, 'counted as a cross-URL duplicate');
  assert.equal(r.rows.length, 1);
});

test('mergeHistory drops intra-run duplicates: same role, two new URLs', () => {
  const existing = [];
  const staging = [
    row('https://indeed.com/v?jk=1', 'Data Analyst', 'Globex'),
    row('https://google.com/r?u=2', 'Data  Analyst', 'GLOBEX'), // same key, diff URL
  ];
  const r = mergeHistory(existing, staging, '2026-06-10');
  assert.equal(r.appended, 1, 'only the first survives');
  assert.equal(r.droppedDuplicateRole, 1);
});

test('mergeHistory keeps two genuinely different roles at the same company', () => {
  const r = mergeHistory(
    [],
    [row('u1', 'Data Analyst', 'Acme'), row('u2', 'Strategy Analyst', 'Acme')],
    '2026-06-10'
  );
  assert.equal(r.appended, 2, 'different roles are not duplicates');
});

test('mergeHistory still appends rows with a blank company (no key collapse)', () => {
  // Defensive: a row with no derivable key should not be silently dropped.
  const r = mergeHistory(
    [],
    [
      ['u1', '2026-06-01', 'jobspy', 'Analyst', '', 'Dublin', 'added', '2026-06-01'].join('\t'),
      ['u2', '2026-06-01', 'jobspy', 'Analyst', '', 'Dublin', 'added', '2026-06-01'].join('\t'),
    ],
    '2026-06-10'
  );
  assert.equal(r.appended, 2, 'no key → URL dedup only, both kept');
  assert.equal(r.droppedDuplicateRole, 0);
});

test('mergeHistory skips lines with no URL', () => {
  const r = mergeHistory([], ['\t2026-06-01\tjobspy\tAnalyst\tAcme'], '2026-06-10');
  assert.equal(r.appended, 0);
});

test('mergeHistory does not mutate the input rows array', () => {
  const existing = [row('u1', 'Analyst', 'Acme')];
  const before = existing.slice();
  mergeHistory(existing, [row('u2', 'Engineer', 'Globex')], '2026-06-10');
  assert.deepEqual(existing, before, 'caller array untouched');
});

// ── parsePipelineLine ──────────────────────────────────────────────────────
test('parsePipelineLine extracts url, company, title', () => {
  assert.deepEqual(
    parsePipelineLine('- [ ] https://x.com/job | Acme Corp | Data Analyst'),
    { url: 'https://x.com/job', company: 'Acme Corp', title: 'Data Analyst' }
  );
});

test('parsePipelineLine handles a checked box and missing company/title', () => {
  assert.deepEqual(parsePipelineLine('- [x] https://x.com/job'), {
    url: 'https://x.com/job',
    company: '',
    title: '',
  });
});

test('parsePipelineLine returns null for non-pipeline lines', () => {
  assert.equal(parsePipelineLine('## Pending'), null);
  assert.equal(parsePipelineLine('random text'), null);
});

// ── filterPipelineLines ────────────────────────────────────────────────────
test('filterPipelineLines keeps a fresh line', () => {
  const r = filterPipelineLines(['- [ ] https://x.com/1 | Acme | Analyst']);
  assert.equal(r.appended, 1);
  assert.deepEqual(r.toAppend, ['- [ ] https://x.com/1 | Acme | Analyst']);
});

test('filterPipelineLines drops a URL already in pipeline/applications', () => {
  const r = filterPipelineLines(
    ['- [ ] https://x.com/1 | Acme | Analyst'],
    { seenUrls: new Set(['https://x.com/1']) }
  );
  assert.equal(r.appended, 0);
  assert.equal(r.droppedUrl, 1);
});

test('filterPipelineLines drops a (company, role) already present in history', () => {
  // Mirrors the script wiring: seenKeys is seeded with the (company, role)
  // keys already on disk in scan-history before this run, so the pipeline line
  // for the SAME job re-surfaced under a different aggregator URL is suppressed.
  const r = filterPipelineLines(
    ['- [ ] https://google.com/r?u=2 | Acme | Analyst'],
    { seenKeys: new Set(['acme\tanalyst']) }
  );
  assert.equal(r.appended, 0);
  assert.equal(r.droppedDuplicateRole, 1);
});

test('filterPipelineLines dedups two staging lines with same role, different URLs', () => {
  const r = filterPipelineLines([
    '- [ ] https://indeed.com/1 | Globex | Data Analyst',
    '- [ ] https://google.com/2 | GLOBEX | data  analyst',
  ]);
  assert.equal(r.appended, 1);
  assert.equal(r.droppedDuplicateRole, 1);
});

test('filterPipelineLines does not mutate the caller-provided seen sets', () => {
  const seenUrls = new Set(['https://x.com/1']);
  const seenKeys = new Set(['acme\tanalyst']);
  filterPipelineLines(['- [ ] https://x.com/2 | Globex | Engineer'], { seenUrls, seenKeys });
  assert.equal(seenUrls.size, 1, 'seenUrls untouched');
  assert.equal(seenKeys.size, 1, 'seenKeys untouched');
});

// ── canonicalizeUrl ─────────────────────────────────────────────────────────
test('canonicalizeUrl folds an old host that only redirects into the current one', () => {
  assert.equal(
    canonicalizeUrl('https://careers.factorialhr.com/job_posting/account-executive-295523'),
    canonicalizeUrl('https://careers.factorial.com/job_posting/account-executive-295523'),
  );
});

test('canonicalizeUrl strips tracking params, keeps functional ones', () => {
  assert.equal(
    canonicalizeUrl('https://boards.greenhouse.io/acme/jobs/123?utm_source=indeed&gh_jid=9'),
    'https://boards.greenhouse.io/acme/jobs/123?gh_jid=9'
  );
});

test('canonicalizeUrl collapses tracking-param twins to one key', () => {
  assert.equal(
    canonicalizeUrl('https://x.com/job?gclid=abc'),
    canonicalizeUrl('https://x.com/job?fbclid=zzz&utm_medium=cpc')
  );
});

test('canonicalizeUrl lowercases host, drops www and fragment, trims slash', () => {
  assert.equal(
    canonicalizeUrl('https://WWW.Example.com/Job/#apply'),
    'https://example.com/Job'
  );
});

test('canonicalizeUrl unwraps a Google-Jobs style redirect wrapper', () => {
  assert.equal(
    canonicalizeUrl('https://www.google.com/search?q=https%3A%2F%2Femployer.com%2Fj%2F7&utm_source=x'),
    'https://employer.com/j/7'
  );
});

test('canonicalizeUrl sorts kept params so order does not split the key', () => {
  assert.equal(
    canonicalizeUrl('https://x.com/job?b=2&a=1'),
    canonicalizeUrl('https://x.com/job?a=1&b=2')
  );
});

test('canonicalizeUrl is fail-open on an unparseable string', () => {
  assert.equal(canonicalizeUrl('not a url'), 'not a url');
  assert.equal(canonicalizeUrl(''), '');
});

// ── canonicalizeRole ────────────────────────────────────────────────────────
test('canonicalizeRole strips (m/f/d)-style gender tags', () => {
  assert.equal(canonicalizeRole('Data Analyst (m/f/d)'), 'data analyst');
  assert.equal(canonicalizeRole('Data Analyst (w/m/x)'), 'data analyst');
});

test('canonicalizeRole strips trailing modality/location after a separator', () => {
  assert.equal(canonicalizeRole('Data Analyst - Remote'), 'data analyst');
  assert.equal(canonicalizeRole('Data Analyst | Dublin'), 'data analyst');
  assert.equal(canonicalizeRole('Data Analyst – Hybrid'), 'data analyst');
});

test('canonicalizeRole strips parenthetical modality and req-ids', () => {
  assert.equal(canonicalizeRole('Data Analyst (Full-time)'), 'data analyst');
  assert.equal(canonicalizeRole('Data Analyst (JR0099)'), 'data analyst');
  assert.equal(canonicalizeRole('Data Analyst #12345'), 'data analyst');
});

test('canonicalizeRole collapses stacked suffixes to one canonical role', () => {
  assert.equal(
    canonicalizeRole('Data Analyst (m/f/d) - Remote'),
    canonicalizeRole('Data Analyst')
  );
});

test('canonicalizeRole is fail-open: never returns empty for a real title', () => {
  // A title that is ONLY a stripped clause must not collapse to '' (would lose the row).
  assert.equal(canonicalizeRole('Remote'), 'remote');
  assert.equal(canonicalizeRole(''), '');
});

test('canonicalizeRole keeps genuinely different roles distinct', () => {
  assert.notEqual(
    canonicalizeRole('Data Analyst'),
    canonicalizeRole('Strategy Analyst')
  );
});

// ── companyRoleKey with canonicalization ─────────────────────────────────────
test('companyRoleKey collapses title boilerplate to one key', () => {
  assert.equal(
    companyRoleKey('Acme', 'Data Analyst (m/f/d)'),
    companyRoleKey('Acme', 'Data Analyst - Remote')
  );
});

// ── isLowQualityRow ──────────────────────────────────────────────────────────
test('isLowQualityRow flags empty / junk titles', () => {
  assert.equal(isLowQualityRow({ title: '', company: 'Acme' }), true);
  assert.equal(isLowQualityRow({ title: 'Apply now', company: 'Acme' }), true);
  assert.equal(isLowQualityRow({ title: 'Multiple positions', company: 'Acme' }), true);
  assert.equal(isLowQualityRow({ title: '-', company: 'Acme' }), true);
});

test('isLowQualityRow flags placeholder companies', () => {
  assert.equal(isLowQualityRow({ title: 'Data Analyst', company: 'Confidential' }), true);
  assert.equal(isLowQualityRow({ title: 'Data Analyst', company: 'Company Name' }), true);
});

test('isLowQualityRow passes a real posting', () => {
  assert.equal(isLowQualityRow({ title: 'Data Analyst', company: 'Acme' }), false);
  assert.equal(isLowQualityRow({ title: 'Data Analyst', company: '' }), false);
});

// ── mergeHistory: URL canonicalization + new counters ────────────────────────
test('mergeHistory treats a tracking-param URL variant as a re-seen row', () => {
  const existing = [row('https://x.com/job', 'Analyst', 'Acme', '2026-06-01')];
  const staging = [row('https://x.com/job?utm_source=indeed', 'Analyst', 'Acme')];
  const r = mergeHistory(existing, staging, '2026-06-10');
  assert.equal(r.updatedScanDates, 1, 'matched existing row despite tracking param');
  assert.equal(r.appended, 0);
  assert.equal(r.rows.length, 1);
});

test('mergeHistory drops intra-batch tracking-param URL twins', () => {
  const staging = [
    row('https://x.com/job', 'Analyst', 'Acme'),
    row('https://x.com/job?gclid=zzz', 'Analyst', 'Acme'),
  ];
  const r = mergeHistory([], staging, '2026-06-10');
  assert.equal(r.appended, 1, 'only the first survives');
  assert.equal(r.droppedDuplicateUrl, 1, 'second counted as URL twin, not role dup');
  assert.equal(r.droppedDuplicateRole, 0);
});

test('mergeHistory collapses title-boilerplate variants of the same job', () => {
  // Same posting, two aggregator titles, two URLs → one row.
  const staging = [
    row('https://indeed.com/v?jk=1', 'Data Analyst (m/f/d)', 'Globex'),
    row('https://google.com/r?u=2', 'Data Analyst - Remote', 'Globex'),
  ];
  const r = mergeHistory([], staging, '2026-06-10');
  assert.equal(r.appended, 1);
  assert.equal(r.droppedDuplicateRole, 1);
});

test('mergeHistory acceptedUrls are canonical', () => {
  const r = mergeHistory([], [row('https://x.com/job?utm_source=x', 'Analyst', 'Acme')], '2026-06-10');
  assert.ok(r.acceptedUrls.has('https://x.com/job'), 'stored canonical, not raw');
});

// ── filterPipelineLines: canonicalization + low-quality guard ────────────────
test('filterPipelineLines drops a tracking-param twin of a pipeline URL', () => {
  const r = filterPipelineLines(
    ['- [ ] https://x.com/1?utm_source=x | Acme | Analyst'],
    { seenUrls: new Set(['https://x.com/1']) }
  );
  assert.equal(r.appended, 0);
  assert.equal(r.droppedUrl, 1);
});

test('filterPipelineLines collapses title-boilerplate variants within a batch', () => {
  const r = filterPipelineLines([
    '- [ ] https://indeed.com/1 | Globex | Data Analyst (m/f/d)',
    '- [ ] https://google.com/2 | Globex | Data Analyst - Remote',
  ]);
  assert.equal(r.appended, 1);
  assert.equal(r.droppedDuplicateRole, 1);
});

test('filterPipelineLines drops low-quality rows out of the inbox', () => {
  const r = filterPipelineLines([
    '- [ ] https://x.com/1 | Acme | Apply now',
    '- [ ] https://x.com/2 | Confidential | Data Analyst',
    '- [ ] https://x.com/3 | Acme | Data Analyst',
  ]);
  assert.equal(r.appended, 1, 'only the real posting survives');
  assert.equal(r.droppedLowQuality, 2);
  assert.deepEqual(r.toAppend, ['- [ ] https://x.com/3 | Acme | Data Analyst']);
});

test('filterPipelineLines reports droppedLowQuality:0 when all rows are real', () => {
  const r = filterPipelineLines(['- [ ] https://x.com/1 | Acme | Data Analyst']);
  assert.equal(r.droppedLowQuality, 0);
  assert.equal(r.appended, 1);
});

// ── header contract ────────────────────────────────────────────────────────
test('HISTORY_HEADER matches the canonical scan-history column order', () => {
  assert.equal(
    HISTORY_HEADER,
    'url\tfirst_seen\tportal\ttitle\tcompany\tlocation\tstatus\tscan_dates'
  );
  assert.equal(HISTORY_HEADER.split('\t').length, 8);
});

// ── seedScanSeen (live ATS-scanner dedup seeding) ───────────────────────────
test('seedScanSeen canonicalizes seed URLs into the dedup space', () => {
  const { seenUrls } = seedScanSeen({
    urls: ['https://x.com/job?utm_source=indeed', 'https://y.com/2#section'],
  });
  // tracking param stripped + fragment dropped → canonical form is in the set
  assert.ok(seenUrls.has(canonicalizeUrl('https://x.com/job')));
  assert.ok(seenUrls.has('https://y.com/2'));
  // the raw (un-canonical) variant is NOT what's stored
  assert.ok(!seenUrls.has('https://x.com/job?utm_source=indeed'));
});

test('seedScanSeen folds scan-history rows into BOTH url and (company,role) sets', () => {
  const rows = [
    row('https://boards.greenhouse.io/acme/jobs/1', 'Data Analyst', 'Acme'),
    row('https://jobs.lever.co/globex/2', 'Product Manager', 'Globex'),
  ];
  const { seenUrls, seenKeys } = seedScanSeen({ historyRows: rows });
  assert.ok(seenUrls.has(canonicalizeUrl('https://boards.greenhouse.io/acme/jobs/1')));
  assert.ok(seenKeys.has(companyRoleKey('Acme', 'Data Analyst')));
  assert.ok(seenKeys.has(companyRoleKey('Globex', 'Product Manager')));
});

test('seedScanSeen normalizes companyRolePairs (boilerplate-tolerant key)', () => {
  const { seenKeys } = seedScanSeen({
    companyRolePairs: [['Acme', 'Data Analyst (m/f/d)']],
  });
  // the (m/f/d) tag is stripped by canonicalizeRole → matches the bare role key
  assert.ok(seenKeys.has(companyRoleKey('Acme', 'Data Analyst')));
  // company punctuation/spacing variants collapse to the same key too
  const { seenKeys: k2 } = seedScanSeen({ companyRolePairs: [['Acme, Inc.', 'Data Analyst']] });
  assert.ok(k2.has(companyRoleKey('Acme Inc', 'Data Analyst')));
});

test('seedScanSeen ignores blank URLs and blank-keyed pairs', () => {
  const { seenUrls, seenKeys } = seedScanSeen({
    urls: ['', null],
    companyRolePairs: [['', 'Role'], ['Acme', '']],
  });
  assert.equal(seenUrls.size, 0);
  assert.equal(seenKeys.size, 0);
});

test('seedScanSeen returns empty sets for empty input', () => {
  const { seenUrls, seenKeys } = seedScanSeen();
  assert.equal(seenUrls.size, 0);
  assert.equal(seenKeys.size, 0);
});

// ── classifyScanOffer (per-offer dedup decision) ────────────────────────────
test('classifyScanOffer: genuinely new offer → new', () => {
  const seen = { seenUrls: new Set(), seenKeys: new Set() };
  const r = classifyScanOffer(
    { url: 'https://x.com/1', company: 'Acme', title: 'Data Analyst' },
    seen
  );
  assert.equal(r.decision, 'new');
  assert.equal(r.canonicalUrl, 'https://x.com/1');
  assert.equal(r.key, companyRoleKey('Acme', 'Data Analyst'));
});

test('classifyScanOffer: same canonical URL (tracking-param twin) → duplicate-url', () => {
  const seen = {
    seenUrls: new Set([canonicalizeUrl('https://x.com/1')]),
    seenKeys: new Set(),
  };
  const r = classifyScanOffer(
    { url: 'https://x.com/1?utm_source=lever', company: 'Acme', title: 'Data Analyst' },
    seen
  );
  assert.equal(r.decision, 'duplicate-url');
  assert.equal(r.canonicalUrl, 'https://x.com/1');
});

test('classifyScanOffer: same (company,role) under a different URL → duplicate-role', () => {
  const seen = {
    seenUrls: new Set(),
    seenKeys: new Set([companyRoleKey('Acme', 'Data Analyst')]),
  };
  const r = classifyScanOffer(
    { url: 'https://other.com/9', company: 'Acme', title: 'Data Analyst (m/f/d)' },
    seen
  );
  // (m/f/d) variant collapses onto the bare role key → caught as a role dup
  assert.equal(r.decision, 'duplicate-role');
});

test('classifyScanOffer: URL match takes precedence over role match', () => {
  const seen = {
    seenUrls: new Set([canonicalizeUrl('https://x.com/1')]),
    seenKeys: new Set([companyRoleKey('Acme', 'Data Analyst')]),
  };
  const r = classifyScanOffer(
    { url: 'https://x.com/1', company: 'Acme', title: 'Data Analyst' },
    seen
  );
  assert.equal(r.decision, 'duplicate-url', 'URL precedence so re-seen rows get scan_dates bumped');
});

test('classifyScanOffer: blank-key offer with a new URL is still new (no false role-dup)', () => {
  const seen = { seenUrls: new Set(), seenKeys: new Set(['anything']) };
  const r = classifyScanOffer({ url: 'https://x.com/1', company: '', title: '' }, seen);
  assert.equal(r.decision, 'new');
  assert.equal(r.key, '');
});

test('classifyScanOffer matches mergeHistory precedence on the same inputs', () => {
  // A role already in history under URL A; the scanner re-finds it under URL B.
  // mergeHistory drops it as a (company,role) dup; classifyScanOffer must agree.
  const existing = [row('https://a.com/1', 'Data Analyst', 'Acme')];
  const stagingLine = row('https://b.com/2', 'Data Analyst', 'Acme');
  const mh = mergeHistory(existing, [stagingLine], '2026-06-02');
  assert.equal(mh.droppedDuplicateRole, 1, 'sanity: mergeHistory drops it');

  const { seenUrls, seenKeys } = seedScanSeen({ historyRows: existing });
  const r = classifyScanOffer(
    { url: 'https://b.com/2', company: 'Acme', title: 'Data Analyst' },
    { seenUrls, seenKeys }
  );
  assert.equal(r.decision, 'duplicate-role', 'classifyScanOffer agrees with mergeHistory');
});

// ── identity: posting ids, non-Latin companies, columns ───────────────────
import {
  postingIdKey,
  listingIdentity,
  lookupListingDates,
  indexListingDates,
} from './merge-staging-core.mjs';
import { HISTORY_COLUMNS } from './scan-history.mjs';

const wide = (o = {}) => HISTORY_COLUMNS.map((c) => o[c] ?? '').join('\t');

test('postingIdKey: portal + id, empty when either is missing', () => {
  assert.equal(postingIdKey('Greenhouse-API', ' 4417 '), 'greenhouse-api:4417');
  assert.equal(postingIdKey('greenhouse-api', ''), '');
  assert.equal(postingIdKey('', '4417'), '');
});

test('listingIdentity: id beats (company, role) beats URL hash', () => {
  assert.deepEqual(
    listingIdentity({ source: 'lever-api', postingId: 'abc', company: 'X', title: 'Y' }),
    { kind: 'id', key: 'lever-api:abc' },
  );
  assert.equal(listingIdentity({ company: 'Acme', title: 'Analyst' }).kind, 'cr');
  const u = listingIdentity({ company: '', title: 'Analyst', url: 'https://x.example/job/1?utm_source=a' });
  assert.equal(u.kind, 'url');
  assert.equal(u.key, listingIdentity({ company: '', title: 'Analyst', url: 'https://x.example/job/1' }).key, 'tracking params do not change the hash');
  assert.equal(listingIdentity({}).kind, 'none');
});

test('companyRoleKey: two different non-Latin companies with the same role no longer collide', () => {
  assert.notEqual(companyRoleKey('Северный Ветер', 'Analyst'), companyRoleKey('Золотой Луч', 'Analyst'));
  assert.notEqual(companyRoleKey('Северный Ветер', 'Analyst'), '');
});

test('classifyScanOffer: same ATS posting id under a new URL is a duplicate-id', () => {
  const seenIds = new Set(['greenhouse-api:4417']);
  const r = classifyScanOffer(
    { url: 'https://boards.example.com/renamed-slug/4417', company: 'Nimbus', title: 'Analyst', source: 'greenhouse-api', postingId: '4417' },
    { seenUrls: new Set(), seenKeys: new Set(), seenIds },
  );
  assert.equal(r.decision, 'duplicate-id');
  assert.equal(r.idKey, 'greenhouse-api:4417');
});

test('classifyScanOffer: same id on a DIFFERENT portal is not a duplicate', () => {
  const r = classifyScanOffer(
    { url: 'https://x.example/1', company: 'Nimbus', title: 'Analyst', source: 'lever-api', postingId: '4417' },
    { seenUrls: new Set(), seenKeys: new Set(), seenIds: new Set(['greenhouse-api:4417']) },
  );
  assert.equal(r.decision, 'new');
});

test('seedScanSeen: ids come from the header-named posting_id column; old rows without it are fine', () => {
  const oldRow = 'https://x.example/old\t2026-01-01\tgreenhouse-api\tAnalyst\tAcme\tCity\tadded\t2026-01-01';
  const newRow = wide({ url: 'https://x.example/new', portal: 'lever-api', title: 'Planner', company: 'Acme', posting_id: 'lv-1' });
  const { seenIds, seenUrls } = seedScanSeen({ historyRows: [oldRow, newRow] });
  assert.deepEqual([...seenIds], ['lever-api:lv-1']);
  assert.equal(seenUrls.size, 2);
});

test('mergeHistory: staging rows of an older/narrower layout are realigned to the canonical columns', () => {
  const narrow = ['url', 'first_seen', 'portal', 'title', 'company', 'location', 'status', 'scan_dates'];
  const staged = ['https://x.example/a', '2026-05-01', 'jobspy-indeed', 'Analyst', 'Nimbus', 'Aldervale', 'added', '2026-05-01'].join('\t');
  const r = mergeHistory([], [staged], '2026-05-01', { columns: HISTORY_COLUMNS, stagingColumns: narrow });
  assert.equal(r.appended, 1);
  assert.equal(r.rows[0].split('\t').length, HISTORY_COLUMNS.length);
  assert.equal(r.rows[0].split('\t')[4], 'Nimbus');
});

test('mergeHistory: a re-seen row gets its missing dates/ids back-filled without overwriting', () => {
  const existing = 'https://x.example/a\t2026-04-01\tgreenhouse-api\tAnalyst\tNimbus\tAldervale\tadded\t2026-04-01';
  const staged = wide({
    url: 'https://x.example/a', first_seen: '2026-05-01', portal: 'greenhouse-api', title: 'Analyst', company: 'Nimbus',
    posted_date: '2026-03-30', deadline: '2026-06-30', posting_id: '99',
  });
  const r = mergeHistory([existing], [staged], '2026-05-01', { columns: HISTORY_COLUMNS });
  assert.equal(r.updatedScanDates, 1);
  const cells = Object.fromEntries(HISTORY_COLUMNS.map((c, i) => [c, r.rows[0].split('\t')[i] ?? '']));
  assert.equal(cells.scan_dates, '2026-04-01|2026-05-01');
  assert.equal(cells.posted_date, '2026-03-30');
  assert.equal(cells.deadline, '2026-06-30');
  assert.equal(cells.posting_id, '99');
  assert.equal(cells.first_seen, '2026-04-01', 'existing cells are never overwritten');
});

test('mergeHistory: same posting id under a changed URL is a re-seen bump, not a new row', () => {
  const existing = wide({ url: 'https://x.example/old-slug', first_seen: '2026-04-01', portal: 'lever-api', title: 'Analyst', company: 'Nimbus', status: 'added', scan_dates: '2026-04-01', posting_id: 'lv-9' });
  const staged = wide({ url: 'https://x.example/new-slug', first_seen: '2026-05-01', portal: 'lever-api', title: 'Analyst II', company: 'Nimbus', posting_id: 'lv-9' });
  const r = mergeHistory([existing], [staged], '2026-05-01');
  assert.equal(r.appended, 0);
  assert.equal(r.updatedScanDates, 1);
});

// ── lookupListingDates: deadline, else posted, else scan date ─────────────

test('lookupListingDates: matches by canonical URL, then by (company, role); picks deadline > posted > scanned', () => {
  const header = HISTORY_COLUMNS.join('\t');
  const rows = [
    wide({ url: 'https://x.example/a', first_seen: '2026-04-01', title: 'Analyst', company: 'Nimbus', deadline: '2026-06-30', posted_date: '2026-03-30' }),
    wide({ url: 'https://x.example/b', first_seen: '2026-04-02', title: 'Planner', company: 'Nimbus', posted_date: '2026-03-31' }),
    'https://x.example/c\t2026-04-03\tgreenhouse-api\tBuyer\tNimbus\tAldervale\tadded\t2026-04-03', // old 8-col row
  ].join('\n');
  const text = `${header}\n${rows}\n`;
  assert.deepEqual(lookupListingDates(text, { url: 'https://www.x.example/a?utm_source=z' }).display, { kind: 'deadline', date: '2026-06-30' });
  assert.deepEqual(lookupListingDates(text, { company: 'NIMBUS', role: 'planner' }).display, { kind: 'posted', date: '2026-03-31' });
  assert.deepEqual(lookupListingDates(text, { url: 'https://x.example/c' }).display, { kind: 'scanned', date: '2026-04-03' });
  assert.equal(lookupListingDates(text, { company: 'Nope', role: 'None' }), null);
});

test('lookupListingDates: works on an old file whose header has only the original 8 columns', () => {
  const text = 'url\tfirst_seen\tportal\ttitle\tcompany\tlocation\tstatus\tscan_dates\nhttps://x.example/c\t2026-04-03\tgreenhouse-api\tBuyer\tNimbus\tAldervale\tadded\t2026-04-03\n';
  assert.deepEqual(lookupListingDates(text, { company: 'Nimbus', role: 'Buyer' }).display, { kind: 'scanned', date: '2026-04-03' });
});

test('indexListingDates: one parse answers many lookups, same answers as lookupListingDates', () => {
  const header = HISTORY_COLUMNS.join('\t');
  const rows = [
    wide({ url: 'https://x.example/a', first_seen: '2026-04-01', title: 'Analyst', company: 'Nimbus', posted_date: '2026-03-30' }),
    wide({ url: 'https://x.example/a2', first_seen: '2026-04-05', title: 'Analyst', company: 'Nimbus', deadline: '2026-07-01' }),
  ].join('\n');
  const text = `${header}\n${rows}\n`;
  const lookup = indexListingDates(text);
  for (const q of [{ url: 'https://x.example/a2' }, { company: 'nimbus', role: 'ANALYST' }, { url: 'https://x.example/zz', company: 'Nimbus', role: 'Analyst' }, { company: 'Nope', role: 'x' }]) {
    assert.deepEqual(lookup(q), lookupListingDates(text, q));
  }
  // The URL wins over the (company, role) key; the first row with a key wins among key matches.
  assert.equal(lookup({ url: 'https://x.example/a2', company: 'Nimbus', role: 'Analyst' }).display.kind, 'deadline');
  assert.equal(lookup({ company: 'Nimbus', role: 'Analyst' }).display.kind, 'posted');
  assert.equal(indexListingDates('')({ company: 'Nimbus', role: 'Analyst' }), null);
});

// ── multi-city programmes: a new city of a known (company, role) ─────────

const city = (url, location, o = {}) => wide({ url, first_seen: '2026-04-01', portal: 'greenhouse-api', title: 'Graduate Programme', company: 'Nimbus Robotics', location, status: 'added', scan_dates: '2026-04-01', ...o });
const offer = (url, location, o = {}) => ({ url, company: 'Nimbus Robotics', title: 'Graduate Programme', location, ...o });
const seedFrom = (rows, pairs = []) => seedScanSeen({ historyRows: rows, historyColumns: HISTORY_COLUMNS, companyRolePairs: pairs });

test('classifyScanOffer: same title in a NEW city → new; same city (any spelling) → duplicate-role', () => {
  const seen = seedFrom([city('https://b.example/lyon', 'Lyon, France')]);
  assert.equal(classifyScanOffer(offer('https://b.example/porto', 'Porto, Portugal'), seen).decision, 'new');
  for (const loc of ['Lyon', 'LYON (Hybrid)', 'Lyon, FR', 'Remote - Lyon']) {
    assert.equal(classifyScanOffer(offer('https://b.example/lyon-2', loc), seen).decision, 'duplicate-role', loc);
  }
});

test('classifyScanOffer: unknown location on either side → duplicate-role', () => {
  const known = seedFrom([city('https://b.example/lyon', 'Lyon')]);
  for (const loc of ['', 'Remote', 'France']) {
    assert.equal(classifyScanOffer(offer('https://b.example/x', loc), known).decision, 'duplicate-role', `new side ${JSON.stringify(loc)}`);
  }
  const unknown = seedFrom([city('https://b.example/old', ''), city('https://b.example/lyon', 'Lyon')]);
  assert.equal(classifyScanOffer(offer('https://b.example/porto', 'Porto'), unknown).decision, 'duplicate-role', 'a history row with no location blocks every city');
  const wild = seedFrom([city('https://b.example/rem', 'Remote, Portugal')]);
  assert.equal(classifyScanOffer(offer('https://b.example/porto', 'Porto'), wild).decision, 'duplicate-role');
});

test('classifyScanOffer: multi-city overlap is a duplicate; the history `locations` cell counts', () => {
  const seen = seedFrom([city('https://b.example/multi', 'Lyon', { locations: 'Lyon|Porto' })]);
  assert.equal(classifyScanOffer(offer('https://b.example/p', 'Porto'), seen).decision, 'duplicate-role');
  assert.equal(classifyScanOffer(offer('https://b.example/np', 'Nice; Porto'), seen).decision, 'duplicate-role');
  assert.equal(classifyScanOffer(offer('https://b.example/n', 'Nice', { locations: ['Nice'] }), seen).decision, 'new');
});

test('classifyScanOffer: a role in the tracker blocks the cities it is known in, not a new one', () => {
  const applied = ['Nimbus Robotics', 'Graduate Programme'];
  for (const seen of [seedFrom([city('https://b.example/lyon', 'Lyon')], [applied]), seedFrom([], [[...applied, 'Lyon, France']])]) {
    assert.equal(classifyScanOffer(offer('https://b.example/porto', 'Porto'), seen).decision, 'new');
    assert.equal(classifyScanOffer(offer('https://b.example/lyon-2', 'Lyon'), seen).decision, 'duplicate-role');
  }
});

test('classifyScanOffer: a key seen only from a tracker (no location) blocks every city', () => {
  const trackerOnly = seedFrom([], [['Nimbus Robotics', 'Graduate Programme']]);
  assert.equal(classifyScanOffer(offer('https://b.example/porto', 'Porto'), trackerOnly).decision, 'duplicate-role');
});

test('classifyScanOffer: url and id rules still win over a new city; no seenLocations = plain key check', () => {
  const seen = seedFrom([city('https://b.example/lyon', 'Lyon', { posting_id: '7' })]);
  assert.equal(classifyScanOffer(offer('https://b.example/lyon?utm_source=x', 'Porto'), seen).decision, 'duplicate-url');
  assert.equal(classifyScanOffer(offer('https://b.example/renamed', 'Porto', { source: 'greenhouse-api', externalId: '7' }), seen).decision, 'duplicate-id');
  const legacy = { seenUrls: new Set(), seenKeys: new Set(seen.seenKeys) };
  assert.equal(classifyScanOffer(offer('https://b.example/porto', 'Porto'), legacy).decision, 'duplicate-role');
});

test('mergeHistory: two cities of one programme in one batch both land, a third repeat of one city does not', () => {
  const r = mergeHistory([], [
    city('https://b.example/lyon', 'Lyon'),
    city('https://b.example/porto', 'Porto'),
    city('https://b.example/lyon-again', 'Lyon, France'),
    city('https://b.example/nowhere', ''),
  ], '2026-05-01', { columns: HISTORY_COLUMNS });
  assert.equal(r.appended, 2);
  assert.equal(r.droppedDuplicateRole, 2);
  assert.deepEqual([...r.appendedUrls].sort(), ['https://b.example/lyon', 'https://b.example/porto']);
});

test('mergeHistory: a new city of a role already on disk is appended; the same city is not', () => {
  const r = mergeHistory([city('https://b.example/lyon', 'Lyon')], [
    city('https://b.example/lyon-2', 'Lyon (Hybrid)'),
    city('https://b.example/porto', 'Porto'),
  ], '2026-04-10', { columns: HISTORY_COLUMNS });
  assert.equal(r.appended, 1);
  assert.equal(r.droppedDuplicateRole, 1);
  assert.equal(r.rows.at(-1).split('\t')[0], 'https://b.example/porto');
});

test('filterPipelineLines: a line whose history row was just appended passes the role check', () => {
  const line = (u) => `- [ ] ${u} | Nimbus Robotics | Graduate Programme`;
  const seenKeys = new Set([companyRoleKey('Nimbus Robotics', 'Graduate Programme')]);
  const r = filterPipelineLines(
    [line('https://b.example/porto'), line('https://b.example/nice'), line('https://b.example/lyon-again')],
    { seenKeys, appendedUrls: new Set(['https://b.example/porto', 'https://b.example/nice']) }
  );
  assert.deepEqual(r.toAppend, [line('https://b.example/porto'), line('https://b.example/nice')]);
  assert.equal(r.droppedDuplicateRole, 1);
});

test('canonicalizeUrl: a SmartRecruiters posting is one identity on both hosts, so the host switch re-adds nothing', () => {
  assert.equal(canonicalizeUrl('https://careers.smartrecruiters.com/Orchard/744000012345678'), canonicalizeUrl('https://jobs.smartrecruiters.com/Orchard/744000012345678?src=board'));
});

test('canonicalizeRole: a clause that says which job it is stays in the key', () => {
  const differ = [
    ['Graduate Programme - Finance', 'Graduate Programme - Marketing'],
    ['Commercial Graduate - Italian Market', 'Commercial Graduate - German Market'],
    ['Pre-Sales Intern', 'Pre-Sales Analyst'],
    ['E-commerce Intern', 'E-mobility Intern'],
    ['Business Analyst', 'Business Analyst (Internship)'],
    ['Business Analyst', 'Business Analyst - Internship'],
    ['Summer Internship (2031)', 'Summer Internship (2032)'],
    ['Sales Path - Italy', 'Sales Path - France'],
  ];
  for (const [a, b] of differ) assert.notEqual(canonicalizeRole(a), canonicalizeRole(b), `${a} / ${b}`);
  for (const t of ['Data Analyst - Remote', 'Data Analyst | Dublin', 'Data Analyst - Full-time', 'Data Analyst (JR0099)', 'Data Analyst – Milan, Italy', 'Data Analyst - Lisbon / Madrid (m/f/d)']) {
    assert.equal(canonicalizeRole(t), 'data analyst', t);
  }
});

test('a yearly programme with a new posting id is admitted once last year\'s is gone', () => {
  const last = city('https://b.example/2031', 'Lyon', { scan_dates: '2031-10-01|2031-11-05', posting_id: '7' });
  const seen = (today) => seedScanSeen({ historyRows: [last], historyColumns: HISTORY_COLUMNS, today });
  const next = offer('https://b.example/2032', 'Lyon', { source: 'greenhouse-api', externalId: '8' });
  assert.equal(classifyScanOffer(next, seen('2031-11-20')).decision, 'duplicate-role');
  assert.equal(classifyScanOffer(next, seen('2032-02-01')).decision, 'new');
  assert.equal(classifyScanOffer({ ...next, externalId: '7' }, seen('2032-02-01')).decision, 'duplicate-id');
});

test('a skipped web-search hit keeps its URL but blocks no live posting of that role', () => {
  const dead = city('https://b.example/dead', '', { status: 'skipped_expired', portal: 'websearch-l3' });
  const seen = seedScanSeen({ historyRows: [dead], historyColumns: HISTORY_COLUMNS, today: '2026-04-02' });
  assert.equal(classifyScanOffer(offer('https://b.example/live', 'Lyon'), seen).decision, 'new');
  assert.equal(classifyScanOffer(offer('https://b.example/dead', 'Lyon'), seen).decision, 'duplicate-url');
});
