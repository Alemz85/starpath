// Unit tests for scripts/lib/patterns-core.mjs
//
// Plain node:test + node:assert, zero external deps.
// Run: node --test scripts/lib/patterns-core.test.mjs
//       (or `npm test` which runs `node --test "scripts/**/*.test.mjs"`)
//
// Coverage:
//   normalizeStatus        — aliases, casing, bold/date stripping, empty
//   classifyOutcome        — positive / negative / self_filtered / pending
//   parseTracker           — header/separator skipping, column mapping, short rows
//   classifyRemote         — geo-restricted precedence, hybrid, global, regional
//   classifyCompanySize    — numeric thresholds, keyword fallback, unknown
//   extractBlockerType     — soft-gap skip, geo/stack/seniority/onsite/other
//   computeFunnel          — cumulative furthest-stage semantics + conversion rates
//   diagnoseFunnel         — weakest-gate selection, outcome gate, tie-break
//   scoreInfo / scoreStats — v2 "M.. E.." + legacy "X/10" cells via tracker-core,
//                            verdict from M/E (eligibility green), report fallback
//   enrichEntries          — report resolver injection, notes fallback
//   computeVerdictFloor    — worst verdict among progressed applications
//   analyzeOutcomes        — threshold gate, full assembly, funnel-led recs,
//                            actionableRate, verdict-floor + skip recs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeStatus,
  classifyOutcome,
  parseTracker,
  classifyRemote,
  classifyCompanySize,
  extractBlockerType,
  computeFunnel,
  diagnoseFunnel,
  enrichEntries,
  analyzeOutcomes,
  scoreInfo,
  scoreStats,
  computeVerdictFloor,
  archetypeFromReportHeader,
  buildArchetypeLookup,
} from './patterns-core.mjs';

/* ───── normalizeStatus ──────────────────────────────────────────────────────*/

test('normalizeStatus: canonical pass-through', () => {
  assert.equal(normalizeStatus('Applied'), 'applied');
  assert.equal(normalizeStatus('Interview'), 'interview');
});

test('normalizeStatus: Spanish aliases fold to canonical', () => {
  assert.equal(normalizeStatus('Aplicado'), 'applied');
  assert.equal(normalizeStatus('Rechazada'), 'rejected');
  assert.equal(normalizeStatus('Entrevista'), 'interview');
  assert.equal(normalizeStatus('Oferta'), 'offer');
});

test('normalizeStatus: strips bold markers and trailing date', () => {
  assert.equal(normalizeStatus('**Applied**'), 'applied');
  assert.equal(normalizeStatus('Applied 2026-06-01 follow-up'), 'applied');
});

test('normalizeStatus: empty / nullish', () => {
  assert.equal(normalizeStatus(''), '');
  assert.equal(normalizeStatus(null), '');
  assert.equal(normalizeStatus(undefined), '');
});

/* ───── classifyOutcome ──────────────────────────────────────────────────────*/

test('classifyOutcome: an answer is positive; applying is not an answer', () => {
  assert.equal(classifyOutcome('Applied'), 'pending');
  assert.equal(classifyOutcome('Responded'), 'positive');
  assert.equal(classifyOutcome('Interview'), 'positive');
  assert.equal(classifyOutcome('Offer'), 'positive');
});

test('classifyOutcome: negative / self_filtered / pending', () => {
  assert.equal(classifyOutcome('Rejected'), 'negative');
  assert.equal(classifyOutcome('Discarded'), 'self_filtered'); // the user's own call
  assert.equal(classifyOutcome('SKIP'), 'self_filtered');
  assert.equal(classifyOutcome('Evaluated'), 'pending');
  // The outcome-stats record decides when there is one.
  assert.equal(classifyOutcome('Applied', { outcome: 'no-response' }), 'negative');
  assert.equal(classifyOutcome('Rejected', { outcome: 'progressed' }), 'positive');
  assert.equal(classifyOutcome('Discarded', { outcome: 'withdrawn' }), 'self_filtered');
});

/* ───── parseTracker ─────────────────────────────────────────────────────────*/

// Current on-disk format carries a Deadline cell between PDF and Report (10-col).
const SAMPLE_TRACKER = `| # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |
|---|------|---------|------|-------|--------|-----|----------|--------|-------|
| 1 | 2026-06-01 | Northwind Analytics | Data Analyst | M8.3 E5.6 | Applied | ✅ | 2026-06-30 | [1](reports/tier-2/northwind.md) | remote EU |
| 2 | 2026-06-02 | Contoso Retail | Strategy | 7.4/10 | Interview | ✅ | Rolling | [2](reports/tier-2/contoso.md) | hybrid |
not a table row
| x | bad | row | skipped | - | - | - | - | - | - |`;

test('parseTracker: maps columns and skips header/separator/non-numeric rows', () => {
  const rows = parseTracker(SAMPLE_TRACKER);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    { num: rows[0].num, company: rows[0].company, role: rows[0].role, status: rows[0].status, score: rows[0].score },
    { num: 1, company: 'Northwind Analytics', role: 'Data Analyst', status: 'Applied', score: 'M8.3 E5.6' }
  );
  assert.equal(rows[0].notes, 'remote EU');
  assert.equal(rows[1].company, 'Contoso Retail');
});

// Regression (audit finding 2): the old parser hard-indexed the legacy 9-column
// layout (report = parts[8]), so on a real 10-column row (Deadline between PDF
// and Report) it read the Deadline as the report link and shifted Notes onto the
// report cell. parseTracker now delegates to the deadline-aware parseAppRow.
test('parseTracker: report/notes land in the right fields on a 10-column row', () => {
  const rows = parseTracker(SAMPLE_TRACKER);
  assert.equal(rows[0].report, '[1](reports/tier-2/northwind.md)'); // NOT '2026-06-30'
  assert.equal(rows[0].notes, 'remote EU');                          // NOT the report link
  assert.equal(rows[1].report, '[2](reports/tier-2/contoso.md)');
  assert.equal(rows[1].notes, 'hybrid');
});

// The report link must survive parsing so enrichEntries can resolve it — a
// mis-shifted report cell would break the entire report-backed analysis.
test('parseTracker: 10-column report link stays resolvable for enrichEntries', () => {
  const enriched = enrichEntries(parseTracker(SAMPLE_TRACKER), (p) => ({ archetype: 'X', path: p }));
  assert.equal(enriched[0].report.path, 'reports/tier-2/northwind.md');
});

test('enrichEntries: resolves literal-parenthesis and percent-encoded report links', () => {
  const entries = [
    { report: '[1](reports/tier-2/Nimbus - Analyst (Lyon).md)', status: 'Applied', notes: '' },
    { report: '[2](reports/tier-2/Nimbus%20-%20Analyst%20%28Lyon%29.md)', status: 'Applied', notes: '' },
  ];
  const enriched = enrichEntries(entries, (p) => ({ path: p }));
  assert.equal(enriched[0].report.path, 'reports/tier-2/Nimbus - Analyst (Lyon).md');
  assert.equal(enriched[1].report.path, 'reports/tier-2/Nimbus - Analyst (Lyon).md');
});

// Geo-restriction classification must still fire when the restriction lives in
// the Notes cell of a current 10-column row (Notes fallback in enrichEntries).
test('parseTracker + enrichEntries: geo-restriction from Notes on a 10-col row', () => {
  const tracker = `| # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |
|---|------|---------|------|-------|--------|-----|----------|--------|-------|
| 1 | 2026-06-01 | Fabrikam Labs | Data Analyst | M6.8 E4.2 | Rejected | ❌ | n/d | [1](reports/tier-3/fabrikam.md) | US only |`;
  const enriched = enrichEntries(parseTracker(tracker), null);
  assert.equal(enriched[0].remoteBucket, 'geo-restricted');
});

test('parseTracker: empty input → []', () => {
  assert.deepEqual(parseTracker(''), []);
  assert.deepEqual(parseTracker(null), []);
});

/* ───── classifyRemote ───────────────────────────────────────────────────────*/

test('classifyRemote: geo-restricted beats general remote', () => {
  assert.equal(classifyRemote('Remote, US only'), 'geo-restricted');
  assert.equal(classifyRemote('US residents'), 'geo-restricted');
});

test('classifyRemote: hybrid/onsite, global, regional, unknown', () => {
  assert.equal(classifyRemote('Hybrid Madrid'), 'hybrid/onsite');
  assert.equal(classifyRemote('Work from anywhere'), 'global remote');
  assert.equal(classifyRemote('Fully remote LATAM'), 'regional remote');
  assert.equal(classifyRemote('something else'), 'unknown');
  assert.equal(classifyRemote(''), 'unknown');
});

/* ───── classifyCompanySize ──────────────────────────────────────────────────*/

test('classifyCompanySize: numeric thresholds', () => {
  assert.equal(classifyCompanySize('30 people'), 'startup');
  assert.equal(classifyCompanySize('~200 employees'), 'scaleup');
  assert.equal(classifyCompanySize('5,000 globally'), 'enterprise');
});

test('classifyCompanySize: keyword fallback + unknown', () => {
  assert.equal(classifyCompanySize('founding team'), 'startup');
  assert.equal(classifyCompanySize('large enterprise'), 'enterprise');
  assert.equal(classifyCompanySize(''), 'unknown');
  assert.equal(classifyCompanySize('mid-stage'), 'unknown');
});

/* ───── extractBlockerType ───────────────────────────────────────────────────*/

test('extractBlockerType: soft/nice gaps are skipped', () => {
  assert.equal(extractBlockerType({ description: 'Python preferred', severity: 'nice to have' }), null);
});

test('extractBlockerType: classifies hard blockers', () => {
  assert.equal(extractBlockerType({ description: 'Visa sponsorship not available', severity: 'hard' }), 'geo-restriction');
  assert.equal(extractBlockerType({ description: 'Requires React + Node', severity: 'hard' }), 'stack-mismatch');
  assert.equal(extractBlockerType({ description: 'Senior level required', severity: 'hard' }), 'seniority-mismatch');
  assert.equal(extractBlockerType({ description: 'On-site only', severity: 'hard' }), 'onsite-requirement');
  assert.equal(extractBlockerType({ description: 'Something unmatched', severity: 'hard' }), 'other');
});

/* ───── computeFunnel ────────────────────────────────────────────────────────
 *
 * The crux: furthest-stage semantics. An entry at "interview" must count toward
 * reachedApplied, reachedResponded AND reachedInterview.
 */

function enrichedFromStatuses(statuses) {
  return statuses.map((status, i) => ({
    num: i + 1, status, normalizedStatus: normalizeStatus(status),
    outcome: classifyOutcome(status), score: 'M7.5 E7.5', priority: 7.5, match: 7.5, ease: 7.5, verdict: 'solid', report: null,
    remoteBucket: 'unknown', companySize: 'unknown', date: '2026-06-01', notes: '',
  }));
}

test('computeFunnel: cumulative reached-counts respect furthest-stage', () => {
  // 5 applied, 3 responded, 2 interview, 1 offer, 2 rejected
  const enriched = enrichedFromStatuses([
    'Applied', 'Applied', 'Applied', 'Applied', 'Applied',
    'Responded', 'Responded', 'Responded',
    'Interview', 'Interview',
    'Offer',
    'Rejected', 'Rejected',
  ]);
  const f = computeFunnel(enriched);
  // reachedApplied = applied(5)+responded(3)+interview(2)+offer(1)+rejected(2) = 13
  assert.equal(f.reached.applied, 13);
  // reachedResponded = responded(3)+interview(2)+offer(1) = 6
  assert.equal(f.reached.responded, 6);
  // reachedInterview = interview(2)+offer(1) = 3
  assert.equal(f.reached.interview, 3);
  assert.equal(f.reached.offer, 1);
  // Rates: over resolved applications (6 answered + 2 rejected; 5 still wait),
  // and only past the outcome gate (8).
  assert.equal(f.resolved, 8);
  assert.equal(f.responseRate, 75);
  assert.equal(f.interviewRate, null); // 6 replies
  assert.equal(f.offerRate, null);     // 3 interviews
  assert.equal(computeFunnel(enriched, { gate: 3 }).interviewRate, 50);
});

test('computeFunnel: stages array carries reached + per-gate rate', () => {
  const f = computeFunnel(enrichedFromStatuses(['Applied', 'Applied', 'Responded', 'Offer']));
  const byStage = Object.fromEntries(f.stages.map(s => [s.stage, s]));
  assert.equal(byStage.applied.rate, null);          // first gate has no prior
  assert.equal(byStage.applied.reached, 4);
  assert.equal(byStage.responded.reached, 2);        // responded(1)+offer(1)
  assert.equal(byStage.interview.reached, 1);        // offer(1)
  assert.equal(byStage.offer.reached, 1);
});

test('computeFunnel: no applications → null rates, zero reached', () => {
  const f = computeFunnel(enrichedFromStatuses(['Evaluated', 'SKIP']));
  assert.equal(f.reached.applied, 0);
  assert.equal(f.responseRate, null);
  assert.equal(f.interviewRate, null);
  assert.equal(f.offerRate, null);
});

/* ───── diagnoseFunnel ───────────────────────────────────────────────────────*/

test('diagnoseFunnel: picks the weakest gate', () => {
  // 80% response (8 of 10), 12% interview (1 of 8): interview is the leak.
  const f = computeFunnel(enrichedFromStatuses([...Array(2).fill('Rejected'), ...Array(7).fill('Responded'), 'Interview']));
  const d = diagnoseFunnel(f);
  assert.equal(d.hasDiagnosis, true);
  assert.equal(d.bottleneck, 'interview');
  assert.match(d.headline, /interview.*of 8, \w+ confidence/i);
  assert.ok(d.lever.length > 0);
});

test('diagnoseFunnel: nothing is diagnosed below the outcome gate', () => {
  const d = diagnoseFunnel(computeFunnel(enrichedFromStatuses([...Array(7).fill('Rejected'), 'Applied', ...Array(5).fill('Discarded')])));
  assert.equal(d.hasDiagnosis, false);
  assert.match(d.reason, /7 of 8 sent applications .* 8 needed/);
});

test('diagnoseFunnel: ties break toward the earlier (upstream) gate', () => {
  // 50% response (2 of 4) and 50% interview (1 of 2).
  const f = computeFunnel(enrichedFromStatuses(['Rejected', 'Rejected', 'Responded', 'Interview']), { gate: 2 });
  assert.equal(diagnoseFunnel(f).bottleneck, 'response');
});

test('diagnoseFunnel: impact is high when the weakest rate is very low', () => {
  const d = diagnoseFunnel(computeFunnel(enrichedFromStatuses([...Array(10).fill('Rejected'), 'Responded'])));
  assert.equal(d.bottleneck, 'response');
  assert.equal(d.impact, 'high');
});

/* ───── enrichEntries ────────────────────────────────────────────────────────*/

test('enrichEntries: resolves report link via injected loader + notes fallback', () => {
  const entries = [
    { num: 1, date: '2026-06-01', company: 'Northwind Analytics', role: 'Analyst', score: 'M8.4 E7.2',
      status: 'Applied', pdf: '✅', report: '[1](reports/tier-2/northwind.md)', notes: 'US only' },
    { num: 2, date: '2026-06-02', company: 'Contoso Retail', role: 'Strat', score: '8/10',
      status: 'Interview', pdf: '✅', report: 'n/a', notes: '' },
  ];
  const loadReport = (rel) => rel === 'reports/tier-2/northwind.md'
    ? { archetype: 'Data Analyst', remote: null, teamSize: '40 people', gaps: [] }
    : null;
  const enriched = enrichEntries(entries, loadReport);
  assert.equal(enriched[0].report.archetype, 'Data Analyst');
  assert.equal(enriched[0].outcome, 'pending');
  // remote fell back to notes ("US only") → geo-restricted
  assert.equal(enriched[0].remoteBucket, 'geo-restricted');
  assert.equal(enriched[0].companySize, 'startup'); // 40 people
  // entry 2 has no parseable report link → null report
  assert.equal(enriched[1].report, null);
  assert.equal(enriched[1].normalizedStatus, 'interview');
  // score info: raw cell kept; v2 → M/E/verdict/priority; legacy → label + legacyScore only
  assert.equal(enriched[0].score, 'M8.4 E7.2');
  assert.equal(enriched[0].scoreLabel, 'M8.4 · E7.2');
  assert.equal(enriched[0].verdict, 'go');
  assert.equal(enriched[0].priority, 7.78);
  assert.equal(enriched[1].scoreLabel, '8/10');
  assert.equal(enriched[1].priority, null); // a v1 Overall is not on Priority's scale
  assert.equal(enriched[1].legacyScore, 8);
  assert.equal(enriched[1].verdict, null);
});

/* ───── scoreInfo / scoreStats ───────────────────────────────────────────────*/

test('scoreInfo: v2 cell → Match/Ease/Priority + grid verdict (eligibility green)', () => {
  assert.deepEqual(scoreInfo('M8.3 E5.6'), {
    scoreLabel: 'M8.3 · E5.6', priority: 6.82, match: 8.3, ease: 5.6, legacyScore: null, verdict: 'stretch',
  });
  assert.equal(scoreInfo('M7.0 E7.5').verdict, 'solid');
  assert.equal(scoreInfo('M6.0 E9.0').verdict, 'skip');
});

test('scoreInfo: legacy cell has no Priority (v1 Overall is off-scale), no verdict without a v2 report', () => {
  assert.deepEqual(scoreInfo('7.4/10'), {
    scoreLabel: '7.4/10', priority: null, match: null, ease: null, legacyScore: 7.4, verdict: null,
  });
  // A v2 report header fills Match/Ease (and so the verdict) for a legacy cell.
  const fromReport = scoreInfo('7.4/10', { scores: { match: 8.2, ease: 7.1 } });
  assert.equal(fromReport.verdict, 'go');
  assert.equal(fromReport.priority, 7.63); // √(8.2 × 7.1) from the v2 report, never the v1 number
  // A stated verdict alone is used when the report has no Match/Ease.
  assert.equal(scoreInfo('7.4/10', { scores: {}, verdict: 'thin' }).verdict, 'thin');
});

test('scoreInfo: unparseable / empty cells are missing, never 0', () => {
  for (const c of ['', 'N/A', '—', null, undefined]) {
    const i = scoreInfo(c);
    assert.equal(i.priority, null);
    assert.equal(i.verdict, null);
    assert.equal(i.scoreLabel, null);
  }
});

test('scoreStats: Priority / Match / Ease averages, verdict tally, actionableRate', () => {
  const rows = ['M8.4 E7.2', 'M8.2 E5.5', 'M7.0 E5.5', '7.0/10', 'N/A'].map(c => scoreInfo(c));
  const st = scoreStats(rows);
  assert.equal(st.count, 3);                // legacy + N/A have no Priority
  assert.deepEqual(st.excluded, { legacy: 1, unscored: 1 });
  assert.equal(st.maxPriority, scoreInfo('M8.4 E7.2').priority);
  assert.equal(st.matchEaseCount, 3);        // legacy has no M/E
  assert.equal(st.avgMatch, round2((8.4 + 8.2 + 7.0) / 3));
  assert.equal(st.verdicts.go, 1);
  assert.equal(st.verdicts.stretch, 1);
  assert.equal(st.verdicts.thin, 1);
  assert.equal(st.actionableRate, 67);      // 2 of 3 known verdicts
  const empty = scoreStats([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.avgPriority, null);
  assert.equal(empty.actionableRate, null);
});

function round2(n) { return Math.round(n * 100) / 100; }

/* ───── computeVerdictFloor ──────────────────────────────────────────────────*/

test('computeVerdictFloor: worst verdict among progressed rows + rows below it', () => {
  const rows = [
    { normalizedStatus: 'interview', verdict: 'go' },
    { normalizedStatus: 'responded', verdict: 'solid' },
    { normalizedStatus: 'offer', verdict: 'stretch' },
    { normalizedStatus: 'rejected', outcome: 'negative', verdict: 'thin' },
    { normalizedStatus: 'rejected', outcome: 'negative', verdict: 'skip' },
    { normalizedStatus: 'applied', outcome: 'pending', verdict: 'skip' }, // no answer yet
    { normalizedStatus: 'rejected', outcome: 'negative', verdict: 'go' },
    { normalizedStatus: 'responded', verdict: null }, // legacy, no verdict → ignored
  ];
  const f = computeVerdictFloor(rows);
  assert.equal(f.lowest, 'solid');
  assert.equal(f.lowestLabel, 'Good fit');
  assert.equal(f.progressedCount, 3);
  assert.equal(f.belowFloor, 2); // thin + skip
  assert.match(f.reasoning, /Good fit or better/);
});

test('computeVerdictFloor: no progressed verdicts → null floor', () => {
  const f = computeVerdictFloor([{ normalizedStatus: 'applied', verdict: 'go' }]);
  assert.equal(f.lowest, null);
  assert.equal(f.progressedCount, 0);
});

/* ───── analyzeOutcomes ──────────────────────────────────────────────────────*/

test('analyzeOutcomes: empty → error', () => {
  const r = analyzeOutcomes([]);
  assert.match(r.error, /No applications/);
});

test('analyzeOutcomes: under threshold → guidance error', () => {
  const enriched = enrichEntries(
    parseTracker(`| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
| 1 | 2026-06-01 | A | R | M7 E7 | Applied | ✅ | n/a | x |
| 2 | 2026-06-02 | B | R | 7/10 | Applied | ✅ | n/a | x |`),
    null
  );
  const r = analyzeOutcomes(enriched, { minThreshold: 5 });
  assert.match(r.error, /Not enough data/);
  assert.equal(r.current, 2);
  assert.equal(r.threshold, 5);
});

test('analyzeOutcomes: full assembly; below the gate the funnel counts but gives no advice', () => {
  const tracker = `| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
| 1 | 2026-06-01 | A | Analyst | M8.4 E7.2 | Applied | ✅ | n/a | remote EU |
| 2 | 2026-06-02 | B | Analyst | M8.1 E5.5 | Applied | ✅ | n/a | remote EU |
| 3 | 2026-06-03 | C | Analyst | M7.0 E5.5 | Rejected | ✅ | n/a | remote EU |
| 4 | 2026-06-04 | D | Analyst | 7.8/10 | Rejected | ✅ | n/a | remote EU |
| 5 | 2026-06-05 | E | Analyst | M8.6 E7.4 | Responded | ✅ | n/a | remote EU |
| 6 | 2026-06-06 | F | Analyst | M7.2 E8.0 | Interview | ✅ | n/a | remote EU |`;
  const enriched = enrichEntries(parseTracker(tracker), null);
  const r = analyzeOutcomes(enriched, { minThreshold: 5 });
  assert.equal(r.error, undefined);
  assert.equal(r.metadata.total, 6);
  // conversion funnel present and consistent
  assert.equal(r.conversionFunnel.reached.applied, 6);   // all 6 left "evaluated"
  assert.equal(r.conversionFunnel.reached.responded, 2); // responded(1)+interview(1)
  assert.equal(r.conversionFunnel.reached.interview, 1);
  assert.equal(r.conversionFunnel.resolved, 4); // two still wait for an answer
  assert.equal(r.funnelDiagnosis.hasDiagnosis, false);
  assert.deepEqual(r.recommendations, []);
  assert.equal(r.archetypeBreakdown[0].conversionRate, null);
  // v2 score aggregates: 5 rows with a verdict (go, stretch, thin, go, solid); legacy row has none
  assert.deepEqual(
    { go: r.verdictMix.go, stretch: r.verdictMix.stretch, solid: r.verdictMix.solid, thin: r.verdictMix.thin },
    { go: 2, stretch: 1, solid: 1, thin: 1 },
  );
  assert.equal(r.actionableRate, 80); // 4 of 5
  assert.equal(r.scoreComparison.positive.count, 2);
  assert.equal(r.scoreComparison.negative.count, 1);           // the legacy 7.8 is excluded…
  assert.equal(r.scoreComparison.negative.excluded.legacy, 1);  // …and counted
  assert.equal(r.scoreComparison.negative.matchEaseCount, 1);
  assert.equal(r.scoreComparison.negative.actionableRate, 0);  // the one known verdict is thin
  assert.equal(r.archetypeBreakdown[0].actionableRate, 80);
  assert.equal(r.verdictFloor.lowest, 'solid');               // progressed: go (E), solid (F)
  assert.equal(r.verdictFloor.progressedCount, 2);
  // v1 fields are gone
  assert.equal(r.scoreThreshold, undefined);
  assert.equal(r.scoreComparison.positive.avg, undefined);
});

test('analyzeOutcomes: past the gate, the diagnosis leads and floor / archetype advice appears with its n', () => {
  const row = (n, score, status) => `| ${n} | 2026-06-0${(n % 9) + 1} | C${n} | Analyst | ${score} | ${status} | ✅ | n/a | x |`;
  const tracker = [
    row(1, 'M8.4 E7.2', 'Interview'), row(2, 'M8.1 E7.5', 'Responded'), row(3, 'M7.4 E7.6', 'Offer'),
    row(4, 'M6.0 E8.0', 'Rejected'), row(5, 'M5.5 E6.0', 'Rejected'), row(6, 'M7.0 E5.5', 'Rejected'),
    row(7, 'M8.4 E7.2', 'Rejected'), row(8, 'M8.4 E7.2', 'Rejected'),
  ].join('\n');
  const r = analyzeOutcomes(enrichEntries(parseTracker(tracker), null), { minThreshold: 5, today: '2026-07-01' });
  assert.equal(r.metadata.analysisDate, '2026-07-01');
  assert.equal(r.verdictFloor.lowest, 'solid');
  assert.equal(r.verdictFloor.belowFloor, 3); // skip, skip, thin
  assert.equal(r.skipApplications, 2);
  assert.equal(r.recommendations[0].action, r.funnelDiagnosis.headline);
  const actions = r.recommendations.map(x => x.action).join('\n');
  assert.match(actions, /verdict Good fit or better/);
  assert.match(actions, /Stop applying to Poor fit roles -- 2 applications/);
  assert.match(actions, /38% of 8 got a reply/);
  assert.doesNotMatch(actions, /\/5|\/10/);
});

test('enrichEntries with outcome records: discarded before sending is not an application sent', () => {
  const tracker = [
    '| 1 | 2026-06-01 | Contoso | Analyst | M8.4 E7.2 | Discarded | ✅ | n/a | x |',
    '| 2 | 2026-06-01 | Fabrikam | Analyst | M8.4 E7.2 | Applied | ✅ | n/a | x |',
    '| 3 | 2026-06-01 | Litware | Analyst | M8.4 E7.2 | Evaluated | ✅ | n/a | x |',
  ].join('\n');
  const enriched = enrichEntries(parseTracker(tracker), null, { records: [{ num: 2, outcome: 'no-response', reach: 'Applied' }] });
  assert.deepEqual(enriched.map(e => [e.outcome, e.reach]), [['self_filtered', 0], ['negative', 1], ['pending', 0]]);
  const f = computeFunnel(enriched);
  assert.deepEqual([f.reached.applied, f.resolved], [1, 1]);
});

/* ───── archetype sources (v2 reports have no | Archetype | row) ─────────── */


test('archetypeFromReportHeader: reads the v2 header line, bold or plain; placeholders and blanks are null', () => {
  assert.equal(archetypeFromReportHeader('# Scouting: Nimbus Robotics — Analyst\n\n**Date:** 2026-06-01\n**Archetype:** Strategy & Ops\n**Match:** 8/10 · **Ease:** 6/10\n'), 'Strategy & Ops')
  assert.equal(archetypeFromReportHeader('Archetype: Data Analyst'), 'Data Analyst')
  assert.equal(archetypeFromReportHeader('**Archetype:** —'), null)
  assert.equal(archetypeFromReportHeader('**Archetype:** {primary}'), null)
  assert.equal(archetypeFromReportHeader('no header here'), null)
  assert.equal(archetypeFromReportHeader(null), null)
})

test('buildArchetypeLookup: latest evaluation of the (company, role) wins; unknown archetypes are skipped', () => {
  const lookup = buildArchetypeLookup([
    { company: 'Nimbus Robotics', role: 'Strategy Analyst', archetype: 'Ops', date: '2026-05-01' },
    { company: 'Nimbus Robotics', role: 'Strategy Analyst', archetype: 'Strategy', date: '2026-06-01' },
    { company: 'Contoso Labs', role: 'Ops Analyst', archetype: 'Unknown', date: '2026-06-01' },
  ])
  assert.equal(lookup({ company: 'nimbus-robotics', role: 'strategy  analyst' }), 'Strategy')
  assert.equal(lookup({ company: 'Contoso Labs', role: 'Ops Analyst' }), null)
  assert.equal(lookup({ company: 'Fabrikam Energy', role: 'Ops Analyst' }), null)
})

test('enrichEntries + analyzeOutcomes: an entry with no report archetype uses the score-history lookup, not "Unknown"', () => {
  const entries = parseTracker(SAMPLE_TRACKER)
  const enriched = enrichEntries(entries, () => ({ archetype: null }), { archetypeFor: () => 'Strategy' })
  assert.ok(enriched.every((e) => e.archetype === 'Strategy'))
  const withReport = enrichEntries(entries, () => ({ archetype: 'Ops' }), { archetypeFor: () => 'Strategy' })
  assert.ok(withReport.every((e) => e.archetype === 'Ops'), 'the report header wins over score-history')
  const result = analyzeOutcomes(enriched, { minThreshold: 1 })
  assert.deepEqual(result.archetypeBreakdown.map((a) => a.archetype), ['Strategy'])
})
