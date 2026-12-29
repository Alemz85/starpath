#!/usr/bin/env node
/**
 * analyze-patterns.mjs — Rejection Pattern Detector for career-ops
 *
 * Parses applications.md + all linked reports, extracts dimensions
 * (archetype, seniority, remote, gaps, Match / Ease / verdict), classifies
 * outcomes, and outputs structured JSON with actionable patterns.
 *
 * Scoring v2 (docs/scoring-v2.md): applications are read as Match · Ease
 * (legacy "X/10" cells shown as-is), Priority is only an aggregate/sort key,
 * and "actionable" = verdict go / stretch / solid (`actionableRate`).
 *
 * Run: node scripts/analyze-patterns.mjs          (JSON to stdout)
 *      node scripts/analyze-patterns.mjs --summary (human-readable table)
 *      node scripts/analyze-patterns.mjs --min-threshold 3
 *      node scripts/analyze-patterns.mjs --scouting (targeting intel from
 *        score-history.tsv — works before any outcomes exist)
 *      node scripts/analyze-patterns.mjs --scouting --summary
 */

import { readFileSync, existsSync } from 'fs';
import { dataRootFor } from './lib/data-root.mjs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { parseScoreHistory, analyzeScouting } from './lib/targeting-core.mjs';
import { VERDICT_ORDER, verdictFromLabel } from './lib/score-bands.mjs';
import { parseTracker, enrichEntries, analyzeOutcomes, archetypeFromReportHeader, buildArchetypeLookup } from './lib/patterns-core.mjs';
import { loadOutcomeInputs } from './lib/outcome-inputs.mjs';
import { analyzeApplicationOutcomes, rejectionPatterns } from './lib/outcome-stats.mjs';

const CAREER_OPS = dataRootFor(dirname(dirname(fileURLToPath(import.meta.url))));  // data root (STARPATH_DATA / private / this checkout)
const APPS_FILE = existsSync(join(CAREER_OPS, 'data/applications.md'))
  ? join(CAREER_OPS, 'data/applications.md')
  : join(CAREER_OPS, 'applications.md');
const SCORE_HISTORY_FILE = join(CAREER_OPS, 'data/score-history.tsv');
const REPORTS_DIR = join(CAREER_OPS, 'reports');

// --- CLI args ---
const args = process.argv.slice(2);
const summaryMode = args.includes('--summary');
const scoutingMode = args.includes('--scouting');
const minThresholdIdx = args.indexOf('--min-threshold');
const MIN_THRESHOLD = minThresholdIdx !== -1 && args[minThresholdIdx + 1] !== undefined
  ? (Number.isNaN(parseInt(args[minThresholdIdx + 1])) ? 5 : parseInt(args[minThresholdIdx + 1]))
  : 5;

// Status normalization, outcome classification, tracker parsing, remote/size
// bucketing, blocker classification, and the whole outcome analysis now live in
// the pure, unit-tested ./lib/patterns-core.mjs. This file is the thin
// file-reading wrapper: it reads applications.md + the linked report files off
// disk, then hands the parsed data to the core.

// --- Parse a single report file ---
function parseReport(reportPath) {
  if (!existsSync(reportPath)) return null;
  const content = readFileSync(reportPath, 'utf-8');
  const report = {
    archetype: null,
    seniority: null,
    remote: null,
    teamSize: null,
    comp: null,
    domain: null,
    scores: {},
    eligibility: null,
    verdict: null,
    gaps: [],
  };

  // Strip bold markers for easier matching
  const plain = content.replace(/\*\*/g, '');

  // Extract Block A table (Role Summary) — works with both EN and ES headers
  const blockARegex = /\|\s*(?:Archetype|Arquetipo)\s*\|\s*(.*?)\s*\|/i;
  const seniorityRegex = /\|\s*(?:Seniority|Nivel|Level)\s*\|\s*(.*?)\s*\|/i;
  const remoteRegex = /\|\s*(?:Remote|Remoto|Location)\s*\|\s*(.*?)\s*\|/i;
  const teamRegex = /\|\s*(?:Team|Team size|Equipo)\s*\|\s*(.*?)\s*\|/i;
  const compRegex = /\|\s*(?:Comp|Salary|Salario|Listed salary)\s*\|\s*(.*?)\s*\|/i;
  const domainRegex = /\|\s*(?:Domain|Dominio|Industry)\s*\|\s*(.*?)\s*\|/i;

  // v2 reports state the archetype in the header (`Archetype: …`); the Block A
  // table row is the legacy shape.
  const archMatch = plain.match(blockARegex);
  report.archetype = archetypeFromReportHeader(plain) || (archMatch ? archMatch[1].trim() : null);

  const senMatch = plain.match(seniorityRegex);
  if (senMatch) report.seniority = senMatch[1].trim();

  const remMatch = plain.match(remoteRegex);
  if (remMatch) report.remote = remMatch[1].trim();

  const teamMatch = plain.match(teamRegex);
  if (teamMatch) report.teamSize = teamMatch[1].trim();

  const compMatch = plain.match(compRegex);
  if (compMatch) report.comp = compMatch[1].trim();

  const domainMatch = plain.match(domainRegex);
  if (domainMatch) report.domain = domainMatch[1].trim();

  // v2 report header (docs/scoring-v2.md §8.5), bold already stripped:
  //   Match: 8.25/10 · Ease: 5.6/10
  //   Eligibility: amber — start date not stated
  //   Verdict: Competitive — prepare first
  const matchLine = plain.match(/^\s*(?:Match|Want):\s*([\d.]+)(?:\s*\/\s*10)?/im);
  const easeMatch = plain.match(/\bEase:\s*([\d.]+)(?:\s*\/\s*10)?/i);
  if (matchLine && easeMatch) {
    report.scores.match = parseFloat(matchLine[1]);
    report.scores.ease = parseFloat(easeMatch[1]);
  }
  const eligMatch = plain.match(/^\s*Eligibility:\s*(green|amber|red)\b/im);
  if (eligMatch) report.eligibility = eligMatch[1].toLowerCase();
  const verdictMatch = plain.match(/^\s*Verdict:\s*([^—\n-]+)/im);
  if (verdictMatch) report.verdict = verdictFromLabel(verdictMatch[1]);  // new and pre-2026-12 labels

  // Extract gaps table
  const gapTableRegex = /\|\s*Gap\s*\|\s*Severity\s*\|.*?\n\|[-|\s]+\n([\s\S]*?)(?:\n\n|\n##|\n\*\*|$)/i;
  const gapTableMatch = content.match(gapTableRegex);
  if (gapTableMatch) {
    const gapRows = gapTableMatch[1].split('\n').filter(r => r.startsWith('|'));
    for (const row of gapRows) {
      const cols = row.split('|').map(s => s.trim()).filter(Boolean);
      if (cols.length >= 2) {
        report.gaps.push({
          description: cols[0],
          severity: cols[1].toLowerCase(),
          mitigation: cols[2] || '',
        });
      }
    }
  }

  return report;
}

// --- Outcome analysis: read files, delegate the math to patterns-core ---
function analyze() {
  const content = existsSync(APPS_FILE) ? readFileSync(APPS_FILE, "utf-8") : "";
  const entries = parseTracker(content);
  // Resolver injected into the pure core so it stays I/O-free: maps a
  // report link (relative to the repo root) to its parsed report object.
  const loadReport = (rel) => parseReport(join(CAREER_OPS, rel));
  // Reports without an archetype fall back to score-history.tsv (same evaluation, same value).
  const scoreRows = existsSync(SCORE_HISTORY_FILE) ? parseScoreHistory(readFileSync(SCORE_HISTORY_FILE, 'utf-8')) : [];
  // What was sent and what came back, from the status log, gated per
  // docs/scoring-statistical-design.md § 3.7: the same records as
  // scripts/outcomes.mjs. The rejections block is present even when the
  // analysis below its threshold returns an error.
  const outcomes = analyzeApplicationOutcomes(loadOutcomeInputs(CAREER_OPS));
  const rejections = rejectionPatterns(outcomes);
  const enriched = enrichEntries(entries, loadReport, { archetypeFor: buildArchetypeLookup(scoreRows), records: outcomes.records });
  return { ...analyzeOutcomes(enriched, { minThreshold: MIN_THRESHOLD }), rejections };
}

function printRejections(rj) {
  if (!rj) return;
  console.log('\nREJECTIONS (from the status log)');
  console.log('-'.repeat(40));
  if (!rj.rejections) {
    console.log('  None logged yet.');
    return;
  }
  console.log(`  ${rj.rejections} rejected${rj.afterProgress ? ` (${rj.afterProgress} after getting a reply or an interview)` : ''}`);
  for (const s of rj.byStage) console.log(`  ${s.stage.padEnd(28)} ${String(s.n).padStart(3)}`);
  const t = rj.timing;
  console.log(`  timing: ${t.fast} fast (≤2d) · ${t.normal} normal · ${t.late} late${t.untimed ? ` · ${t.untimed} approximate dates` : ''}`);
  console.log(t.sample.sufficient
    ? `  median ${t.medianDays} days; fast ${t.fast} of ${t.sample.n} (${t.sample.confidence})`
    : `  timing patterns withheld: ${t.sample.n} exactly dated rejections, ${t.sample.gate} needed`);
}

// --- Summary mode (human-readable) ---
function printSummary(result) {
  if (result.error) {
    console.log(`\n${result.error}`);
    printRejections(result.rejections);
    console.log('');
    return;
  }

  const { metadata, funnel, conversionFunnel, funnelDiagnosis, actionableRate, verdictMix, scoreComparison, archetypeBreakdown, blockerAnalysis, remotePolicy, verdictFloor, skipApplications, techStackGaps, recommendations } = result;

  console.log(`\n${'='.repeat(60)}`);
  console.log(`  Pattern Analysis — ${metadata.analysisDate}`);
  console.log(`  ${metadata.total} applications (${metadata.dateRange.from} to ${metadata.dateRange.to})`);
  console.log(`${'='.repeat(60)}\n`);

  // Funnel
  console.log('CONVERSION FUNNEL');
  console.log('-'.repeat(40));
  const funnelOrder = ['evaluated', 'applied', 'responded', 'interview', 'offer', 'rejected', 'discarded', 'skip'];
  for (const status of funnelOrder) {
    if (funnel[status]) {
      const pct = Math.round((funnel[status] / metadata.total) * 100);
      console.log(`  ${status.padEnd(15)} ${String(funnel[status]).padStart(3)} (${pct}%)`);
    }
  }

  // Stage conversion — where applications are actually being lost.
  if (conversionFunnel && conversionFunnel.reached.applied > 0) {
    console.log('\nSTAGE CONVERSION (where you lose applications)');
    console.log('-'.repeat(40));
    const fromLabel = { resolved: 'have an answer (or got none in time)', responded: 'got a response', interview: 'reached interview' };
    for (const s of conversionFunnel.stages) {
      const rateStr = s.rate === null ? '   —' : `${String(s.rate).padStart(3)}%`;
      const fromStr = s.fromPrev ? ` of those who ${fromLabel[s.fromPrev] || s.fromPrev}` : '';
      console.log(`  ${s.label.padEnd(20)} ${String(s.reached).padStart(3)}   ${rateStr}${s.rate === null ? '' : fromStr}`);
    }
    if (funnelDiagnosis && funnelDiagnosis.hasDiagnosis) {
      console.log(`\n  → ${funnelDiagnosis.headline}`);
      console.log(`    ${funnelDiagnosis.lever}`);
    } else if (funnelDiagnosis && funnelDiagnosis.reason) {
      console.log(`\n  → ${funnelDiagnosis.reason}`);
    }
  }

  // Verdict mix across all applications with a known verdict
  const mix = verdictLine(verdictMix);
  if (mix) {
    console.log('\nVERDICT MIX (applications with a known verdict)');
    console.log('-'.repeat(40));
    console.log(`  ${mix}`);
    if (actionableRate !== null) console.log(`  ${actionableRate}% actionable (go / stretch / solid)`);
    if (skipApplications > 0) console.log(`  ${skipApplications} application(s) sent to Poor fit listings`);
  }

  // Match / Ease by outcome (Priority is the sort key only; legacy X/10 rows are
  // excluded from it and counted)
  console.log('\nMATCH · EASE BY OUTCOME');
  console.log('-'.repeat(40));
  for (const [group, stats] of Object.entries(scoreComparison)) {
    if (stats.count === 0) continue;
    const we = stats.matchEaseCount > 0 ? `M ${stats.avgMatch} · E ${stats.avgEase}` : 'M — · E —';
    const act = stats.actionableRate === null ? '' : `  ${stats.actionableRate}% actionable`;
    const ex = stats.excluded?.legacy ? `; ${stats.excluded.legacy} legacy X/10 excluded` : '';
    console.log(`  ${group.padEnd(15)} ${we}  (${stats.count} entries, priority ${stats.minPriority}–${stats.maxPriority}${ex})${act}`);
  }

  // Archetypes
  if (archetypeBreakdown.length > 0) {
    console.log('\nARCHETYPES');
    console.log('-'.repeat(40));
    for (const a of archetypeBreakdown.slice(0, 10)) {
      const act = a.actionableRate === null ? '' : `, ${a.actionableRate}% actionable`;
      console.log(`  ${a.archetype.slice(0, 32).padEnd(33)} ${String(a.total).padStart(3)} total, ${a.positive} of ${a.resolved} resolved got a reply${a.conversionRate === null ? '' : ` (${a.conversionRate}%)`}${act}`);
    }
  }

  printRejections(result.rejections);

  // Blockers
  if (blockerAnalysis.length > 0) {
    console.log('\nTOP BLOCKERS');
    console.log('-'.repeat(40));
    for (const b of blockerAnalysis) {
      console.log(`  ${b.blocker.padEnd(20)} ${String(b.frequency).padStart(2)}x (${b.percentage}% of all)`);
    }
  }

  // Remote policy
  console.log('\nREMOTE POLICY');
  console.log('-'.repeat(40));
  for (const r of remotePolicy) {
    console.log(`  ${r.policy.padEnd(20)} ${String(r.total).padStart(2)} total, ${r.positive} of ${r.resolved} resolved got a reply${r.conversionRate === null ? '' : ` (${r.conversionRate}%)`}`);
  }

  // Tech gaps
  if (techStackGaps.length > 0) {
    console.log('\nTOP TECH STACK GAPS (negative outcomes)');
    console.log('-'.repeat(40));
    for (const g of techStackGaps.slice(0, 10)) {
      console.log(`  ${g.skill.padEnd(20)} ${g.frequency}x`);
    }
  }

  // Verdict floor (a band from the verdict, never a numeric cut-off)
  console.log(`\nVERDICT FLOOR: ${verdictFloor.lowest ? `${verdictFloor.lowestLabel} or better` : 'n/a'}`);
  console.log(`  ${verdictFloor.reasoning}`);

  // Recommendations
  if (recommendations.length > 0) {
    console.log(`\nRECOMMENDATIONS`);
    console.log('='.repeat(60));
    for (let i = 0; i < recommendations.length; i++) {
      const r = recommendations[i];
      console.log(`  ${i + 1}. [${r.impact.toUpperCase()}] ${r.action}`);
      console.log(`     ${r.reasoning}`);
    }
  }

  console.log('');
}

// --- Scouting targeting summary (human-readable) ---
function verdictLine(verdicts) {
  if (!verdicts) return '';
  const parts = VERDICT_ORDER.slice().reverse()
    .filter(v => verdicts[v] > 0)
    .map(v => `${v} ${verdicts[v]}`);
  return parts.join(' · ');
}

function printEligibility(elig) {
  if (!elig || elig.total === 0) return;
  console.log('\nELIGIBILITY GATE (all listings, blocked included)');
  console.log('-'.repeat(40));
  const st = elig.status;
  console.log(`  green ${st.green} · amber ${st.amber} · red ${st.red}  (${elig.redShare}% red, ${elig.amberShare}% amber of ${elig.total})`);
  for (const c of elig.byCheck) {
    const top = c.topReasons[0] ? `  — ${c.topReasons[0].reason}` : '';
    console.log(`  ${c.check.padEnd(14)} red ${String(c.red).padStart(3)} (${String(c.redShare).padStart(2)}%) · amber ${String(c.amber).padStart(3)} (${String(c.amberShare).padStart(2)}%)${top}`);
  }
}

function printScoutingSummary(result) {
  if (result.error) {
    console.log(`\n${result.error}\n`);
    if (result.eligibility) { printEligibility(result.eligibility); console.log(''); }
    return;
  }
  const { metadata, landscape, archetypePerformance, dimensionDrag, eligibility, cityExposure, recommendations } = result;

  console.log(`\n${'='.repeat(60)}`);
  console.log(`  Targeting Intelligence — ${metadata.analysisDate}`);
  console.log(`  ${metadata.evaluated} scored evaluations + ${metadata.blocked} blocked (${metadata.dateRange.from} to ${metadata.dateRange.to})`);
  console.log(`${'='.repeat(60)}\n`);

  console.log('LANDSCAPE');
  console.log('-'.repeat(40));
  console.log(`  avg Match ${landscape.avgMatch} · Ease ${landscape.avgEase}  (median M ${landscape.medianMatch} · E ${landscape.medianEase})`);
  const mix = verdictLine({ ...landscape.verdicts, blocked: landscape.blocked });
  if (mix) console.log(`  ${mix}`);
  console.log(`  ${landscape.actionableShare}% actionable (go / stretch / solid) · ${landscape.wastedShare}% skip · ${landscape.blockedShare}% blocked`);

  console.log('\nARCHETYPE PERFORMANCE (most actionable first)');
  console.log('-'.repeat(40));
  for (const a of archetypePerformance.slice(0, 10)) {
    const blocked = a.blocked ? `  +${a.blocked} blocked` : '';
    console.log(`  ${a.archetype.slice(0, 32).padEnd(33)} W ${String(a.avgMatch).padStart(4)} · E ${String(a.avgEase).padStart(4)}  ${String(a.count).padStart(3)} roles  ${a.actionableRate}% actionable${blocked}`);
  }

  console.log('\nDIMENSION DRAG (weakest first — fix the top one)');
  console.log('-'.repeat(40));
  for (const d of dimensionDrag) {
    const tag = `(${d.group})`;
    console.log(`  ${d.label.padEnd(22)} ${tag.padEnd(12)} avg ${String(d.avg).padStart(4)}  (low in ${d.lowShare}% of evals)`);
  }

  printEligibility(eligibility);

  if (cityExposure.length > 0) {
    console.log('\nWHERE ACTIONABLE MATCHES CLUSTER (go / stretch / solid)');
    console.log('-'.repeat(40));
    for (const c of cityExposure.slice(0, 8)) {
      console.log(`  ${c.city.padEnd(24)} ${c.count}x`);
    }
  }

  if (recommendations.length > 0) {
    console.log(`\nTARGETING MOVES`);
    console.log('='.repeat(60));
    recommendations.forEach((r, i) => {
      console.log(`  ${i + 1}. [${r.impact.toUpperCase()}] ${r.action}`);
      console.log(`     ${r.reasoning}`);
    });
  }
  console.log('');
}

// --- Run ---
let result;
if (scoutingMode) {
  const tsv = existsSync(SCORE_HISTORY_FILE) ? readFileSync(SCORE_HISTORY_FILE, 'utf-8') : '';
  result = analyzeScouting(parseScoreHistory(tsv));
} else {
  result = analyze();
}

if (summaryMode) {
  if (scoutingMode) printScoutingSummary(result);
  else printSummary(result);
} else {
  console.log(JSON.stringify(result, null, 2));
}

if (result.error) process.exit(1);
