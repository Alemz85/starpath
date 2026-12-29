// patterns-core.mjs — pure outcome-pattern math over data/applications.md.
//
// analyze-patterns.mjs has two jobs that answer two different questions:
//
//   --scouting  → "where is the LANDSCAPE offering me actionable matches
//                  (verdict go / stretch / solid), which dimension drags Match
//                  or Ease down, and which eligibility check keeps blocking
//                  listings?"  (targeting-core.mjs; rich from day one, before
//                  any application has been sent.)
//
//   default     → "now that I've actually APPLIED to things and heard back,
//                  what's costing me applications?"  (this module.) This signal
//                  only exists once outcomes accumulate in applications.md.
//
// The targeting path was extracted into targeting-core.mjs and unit-tested long
// ago; the outcome path lived entirely inline in the CLI and was never tested.
// This module extracts that math so it can be exhaustively covered, and — while
// doing it — adds the single most decision-useful thing the inline version was
// missing: a **stage-conversion funnel**. The old funnel was just raw counts per
// status; it could tell you "8 applied, 1 offer" but not *where* the pipeline
// leaks. A job-seeker's most actionable question is "am I failing to get
// responses, failing to convert responses into interviews, or failing to close
// interviews into offers?" — three very different problems with three very
// different fixes. computeFunnel answers exactly that, and diagnoseFunnel names
// the weakest stage.
//
// Scoring v2 (docs/scoring-v2.md): applications.md Score cells are
// "M8.3 E5.6" (Match + Ease) or legacy "7.4/10" (kept valid, shown as-is). They
// are read only through tracker-core's parseScoreCell / displayScoreCell;
// Priority (√(Match·Ease), v2 cells only — a legacy v1 Overall is not on that
// scale, so legacy cells are excluded from Priority stats and counted) is the one
// number per row and only ever an aggregate/sort key. The verdict is derived
// from Match/Ease through scouting-core's verdictFromCells with eligibility
// green (blocked listings are never promoted to applications.md); legacy rows
// have no verdict unless the linked report states one. "Actionable" = verdict
// go / stretch / solid.
//
// Everything here is a pure function of its inputs — no filesystem, no clock, no
// globals, no mutation. The thin file/CLI wrapper stays in analyze-patterns.mjs.

import { parseAppRow, parseScoreCell, displayScoreCell } from './tracker-core.mjs'
import { verdictFromCells } from './scouting-core.mjs'
import { computePriority, verdictRank, VERDICT_ORDER, VERDICT_LABELS } from './score-bands.mjs'
import { ACTIONABLE_VERDICTS, normalizeArchetype } from './targeting-core.mjs'
import { normalizeCompany, normalizeRole } from './dedup-index.mjs'
import { reportLinkTarget } from './report-link.mjs'
import { OUTCOME_GATES, describeSample } from './scoring-stats.mjs'
import { todayLocal } from './status-ledger.mjs'

/* ───── Status normalization (mirrors verify-pipeline.mjs) ──────────────────
 *
 * applications.md statuses drift across languages and casings. We fold them to
 * a canonical lowercase token so every downstream aggregate is stable. Scouting
 * observations live in data/scouting.md and are NOT parsed here.
 */
export const STATUS_ALIASES = {
  'evaluada': 'evaluated', 'condicional': 'evaluated', 'hold': 'evaluated',
  'evaluar': 'evaluated', 'verificar': 'evaluated',
  'aplicado': 'applied', 'enviada': 'applied', 'aplicada': 'applied',
  'applied': 'applied', 'sent': 'applied',
  'respondido': 'responded',
  'entrevista': 'interview',
  'oferta': 'offer',
  'rechazado': 'rejected', 'rechazada': 'rejected',
  'descartado': 'discarded', 'descartada': 'discarded',
  'cerrada': 'discarded', 'cancelada': 'discarded',
  'no aplicar': 'skip', 'no_aplicar': 'skip', 'monitor': 'skip', 'geo blocker': 'skip',
}

export function normalizeStatus(raw) {
  if (!raw) return ''
  const clean = String(raw).replace(/\*\*/g, '').trim().toLowerCase()
    .replace(/\s+\d{4}-\d{2}-\d{2}.*$/, '').trim()
  return STATUS_ALIASES[clean] || clean
}

/* ───── Outcome classification ──────────────────────────────────────────────
 *
 * What came back, per docs/scoring-statistical-design.md § 3.7. The CLI passes
 * the outcome-stats record of each application that was sent (status log, dates,
 * no-response rule), so this lens and scripts/outcomes.mjs count the same
 * things:
 *   positive       got a reply, an interview or an offer (progressed)
 *   negative       rejected, or no reply past the no-response limit
 *   pending        sent, no answer yet; or evaluated, no decision yet
 *   self_filtered  never sent (SKIP, Discarded before sending) or withdrawn
 * Without records the status alone decides: "Applied" is not an answer, so it
 * is pending, and "Discarded" is the user's own call.
 */
const OUTCOME_BUCKET = {
  progressed: 'positive', rejected: 'negative', 'no-response': 'negative', pending: 'pending', withdrawn: 'self_filtered',
}
export function classifyOutcome(status, record = null) {
  if (record) return OUTCOME_BUCKET[record.outcome] ?? 'pending'
  const s = normalizeStatus(status)
  if (['interview', 'offer', 'responded'].includes(s)) return 'positive'
  if (s === 'rejected') return 'negative'
  if (['skip', 'discarded'].includes(s)) return 'self_filtered'
  return 'pending' // evaluated, applied
}

const REACH = { applied: 1, responded: 2, interview: 3, offer: 4 }

/** How far an application got: 0 = never sent, 1 applied … 4 offer. */
function reachOf(e) {
  if (Number.isFinite(e.reach)) return e.reach
  return REACH[e.normalizedStatus] ?? (e.normalizedStatus === 'rejected' ? 1 : 0)
}

/** Share of `k` in `n` as a whole percent, or null under the outcome gate. */
function gatedRate(k, n, gate = OUTCOME_GATES.minResolved) {
  return describeSample(n, gate).sufficient ? Math.round((k / n) * 100) : null
}

/* ───── applications.md parsing ─────────────────────────────────────────────
 *
 * The canonical column order carries an OPTIONAL Deadline cell between PDF and
 * Report:
 *   | # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |
 * Real writers (merge-tracker) emit that 10-column form; the legacy 9-column
 * form (no Deadline) is still valid on disk. Hand-indexing `report = parts[8]`
 * is therefore wrong for current data — it reads the Deadline as the report and
 * shifts Notes onto the report cell. We delegate to parseAppRow (tracker-core),
 * exactly like deadlines-core / followup-cadence-core, so the report/notes
 * indices are resolved by the shared, deadline-aware logic.
 */
export function parseTracker(content) {
  if (!content) return []
  const entries = []
  for (const line of content.split('\n')) {
    const row = parseAppRow(line)
    if (!row) continue
    entries.push({
      num: row.num, date: row.date, company: row.company, role: row.role,
      score: row.score, status: row.status, pdf: row.pdf, report: row.report,
      notes: row.notes,
    })
  }
  return entries
}

/* ───── Remote-policy bucketing ─────────────────────────────────────────────*/
export function classifyRemote(raw) {
  if (!raw) return 'unknown'
  const lower = raw.toLowerCase()
  if (/\b(us[- ]?only|canada[- ]?only|residents only|usa only|us residents|canada residents)\b/.test(lower)) return 'geo-restricted'
  if (/\bargentina\s+remote\s+only\b/.test(lower)) return 'geo-restricted'
  if (/\b(hybrid|on-?site|office|columbus|cape town|relocat)\b/.test(lower)) return 'hybrid/onsite'
  if (/\b(global|anywhere|worldwide|no restrict|70\+|work from anywhere)\b/.test(lower)) return 'global remote'
  if (/\b(remote|latam|americas|brazil|fully remote)\b/.test(lower)) return 'regional remote'
  return 'unknown'
}

/* ───── Company-size bucketing ──────────────────────────────────────────────*/
export function classifyCompanySize(teamSize) {
  if (!teamSize) return 'unknown'
  const lower = teamSize.toLowerCase()
  const nums = lower.match(/[\d,]+/g)
  if (nums) {
    const max = Math.max(...nums.map(n => parseInt(n.replace(/,/g, ''), 10)))
    if (max <= 50) return 'startup'
    if (max <= 500) return 'scaleup'
    return 'enterprise'
  }
  if (/\b(small|elite|tiny|founding)\b/.test(lower)) return 'startup'
  if (/\b(large|enterprise|global)\b/.test(lower)) return 'enterprise'
  return 'unknown'
}

/* ───── Hard-blocker classification from a gap ──────────────────────────────*/
export function extractBlockerType(gap) {
  const desc = (gap.description || '').toLowerCase()
  const sev = (gap.severity || '').toLowerCase()
  if (sev.includes('nice') || sev.includes('soft')) return null // skip soft gaps
  if (/\b(residency|us[- ]only|canada|location|visa|geo|country|region)\b/.test(desc)) return 'geo-restriction'
  if (/\b(javascript|typescript|python|ruby|java|go|rust|node|react|angular|vue|django|flask|rails)\b/.test(desc)) return 'stack-mismatch'
  if (/\b(senior|staff|lead|principal|director|manager|head)\b/.test(desc)) return 'seniority-mismatch'
  if (/\b(hybrid|on-?site|office|relocat)\b/.test(desc)) return 'onsite-requirement'
  return 'other'
}

/* ───── Small numeric helpers ───────────────────────────────────────────────*/
const round2 = (n) => Math.round(n * 100) / 100
const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 100) : null)

/** Zeroed tally over every verdict key (blocked included, for completeness). */
function emptyVerdicts() {
  return Object.fromEntries(VERDICT_ORDER.map(v => [v, 0]))
}

/**
 * Score stats for one group of enriched rows (rows without a parseable score
 * are skipped, never read as 0):
 *   { count, avgPriority, minPriority, maxPriority,
 *     matchEaseCount, avgMatch, avgEase, verdicts, actionableRate,
 *     excluded: { legacy, unscored } }
 *   count          rows with a Priority (√(M·E); v2 cells, or a legacy cell
 *                  whose linked v2 report states Match/Ease)
 *   excluded       legacy = legacy "X.X/10" cells with no v2 Match/Ease (a v1
 *                  Overall can't be placed on Priority's scale, same rule as
 *                  calibration-advisor); unscored = no parseable score
 *   matchEaseCount  rows with v2 Match/Ease (avgMatch/avgEase are over these)
 *   verdicts       tally over VERDICT_ORDER of rows with a known verdict
 *   actionableRate % of rows with a known verdict that are go/stretch/solid
 * Averages are null when their sample is empty.
 */
export function scoreStats(rows) {
  const prios = rows.map(r => r.priority).filter(Number.isFinite)
  const we = rows.filter(r => Number.isFinite(r.match) && Number.isFinite(r.ease))
  const verdicts = emptyVerdicts()
  let known = 0
  for (const r of rows) {
    if (r.verdict && r.verdict in verdicts) { verdicts[r.verdict]++; known++ }
  }
  const actionable = ACTIONABLE_VERDICTS.reduce((a, v) => a + verdicts[v], 0)
  const excluded = { legacy: 0, unscored: 0 }
  for (const r of rows) {
    if (Number.isFinite(r.priority)) continue
    if (r.legacyScore != null) excluded.legacy++
    else excluded.unscored++
  }
  return {
    count: prios.length,
    avgPriority: prios.length ? round2(mean(prios)) : null,
    minPriority: prios.length ? Math.min(...prios) : null,
    maxPriority: prios.length ? Math.max(...prios) : null,
    matchEaseCount: we.length,
    avgMatch: we.length ? round2(mean(we.map(r => r.match))) : null,
    avgEase: we.length ? round2(mean(we.map(r => r.ease))) : null,
    verdicts,
    actionableRate: pct(actionable, known),
    excluded,
  }
}

/* ───── Score cell → Match / Ease / Priority / verdict ───────────────────────
 *
 * One applications.md row's score info, read through tracker-core:
 *   v2 cell "M8.3 E5.6" → match 8.3, ease 5.6, priority √(w·e), verdict from
 *                         the grid with eligibility green
 *   legacy "7.4/10"     → legacyScore 7.4, priority null (a v1 Overall is not
 *                         on Priority's scale); Match / Ease / priority / verdict
 *                         from the linked report when it states them (a v2
 *                         report header), else null
 *   unparseable         → all null (never 0)
 * `report` is the parsed report ({ scores: { match, ease }, verdict }) or null.
 */
export function scoreInfo(cell, report = null) {
  const parsed = parseScoreCell(cell)
  const out = {
    scoreLabel: parsed ? displayScoreCell(cell) : null,
    priority: parsed && 'match' in parsed ? computePriority(parsed.match, parsed.ease) : null,
    match: null,
    ease: null,
    legacyScore: parsed && 'legacy' in parsed ? parsed.legacy : null,
    verdict: null,
  }
  if (parsed && 'match' in parsed) {
    out.match = parsed.match
    out.ease = parsed.ease
  } else {
    const rw = Number(report?.scores?.match)
    const re = Number(report?.scores?.ease)
    if (Number.isFinite(rw) && Number.isFinite(re)) {
      out.match = rw
      out.ease = re
      if (out.priority === null) out.priority = computePriority(rw, re)
    }
  }
  if (out.match !== null && out.ease !== null) {
    out.verdict = verdictFromCells({ match: out.match, ease: out.ease, eligibility: 'green' }).verdict
  } else if (report?.verdict && VERDICT_ORDER.includes(report.verdict)) {
    out.verdict = report.verdict
  }
  return out
}

/* ───── Stage-conversion funnel ─────────────────────────────────────────────
 *
 * THE new decision-useful insight. The pipeline is a sequence of gates:
 *
 *   applied → responded → interview → offer
 *
 * A status only ever reflects the FURTHEST stage a listing reached (an entry at
 * "interview" already cleared "applied" and "responded"; an "offer" cleared all
 * three; a "rejected"/"discarded" sat at whatever stage it died). So the count
 * that *ever reached* a stage is the sum of every listing now at or beyond it.
 * That cumulative count is what makes a conversion ratio meaningful.
 *
 * Reached-counts (cumulative, furthest stage; outcome-stats `reach` when known):
 *   applied   = applications that were SENT (never an evaluation the user
 *               discarded before sending)
 *   responded = responded + interview + offer
 *   interview = interview + offer
 *   offer     = offer
 *
 * The response rate is over RESOLVED applications (an answer, or silence past
 * the no-response limit): one sent last week has not failed yet. The later
 * rates are over the applications that reached the previous stage. Every rate
 * is null until its base reaches OUTCOME_GATES.minResolved (docs § 3.7); the
 * counts always stay.
 */
export function computeFunnel(enriched, { gate = OUTCOME_GATES.minResolved } = {}) {
  const counts = { evaluated: 0, applied: 0, responded: 0, interview: 0, offer: 0, rejected: 0, discarded: 0, skip: 0 }
  for (const e of enriched) {
    const s = e.normalizedStatus
    if (counts[s] !== undefined) counts[s]++
  }

  const sent = enriched.filter(e => reachOf(e) >= 1)
  const reachedApplied = sent.length
  const reachedResponded = sent.filter(e => reachOf(e) >= 2).length
  const reachedInterview = sent.filter(e => reachOf(e) >= 3).length
  const reachedOffer = sent.filter(e => reachOf(e) >= 4).length
  const resolved = sent.filter(e => e.outcome === 'positive' || e.outcome === 'negative').length

  const ratio = (num, den) => gatedRate(num, den, gate)

  const stages = [
    { stage: 'applied', label: 'Applied', reached: reachedApplied, fromPrev: null, rate: null },
    { stage: 'responded', label: 'Got a response', reached: reachedResponded, fromPrev: 'resolved', rate: ratio(reachedResponded, resolved) },
    { stage: 'interview', label: 'Reached interview', reached: reachedInterview, fromPrev: 'responded', rate: ratio(reachedInterview, reachedResponded) },
    { stage: 'offer', label: 'Got an offer', reached: reachedOffer, fromPrev: 'interview', rate: ratio(reachedOffer, reachedInterview) },
  ]

  return {
    counts,
    gate,
    resolved,
    reached: { applied: reachedApplied, responded: reachedResponded, interview: reachedInterview, offer: reachedOffer },
    stages,
    responseRate: ratio(reachedResponded, resolved),
    interviewRate: ratio(reachedInterview, reachedResponded),
    offerRate: ratio(reachedOffer, reachedInterview),
  }
}

/* ───── Funnel diagnosis ─────────────────────────────────────────────────────
 *
 * Names the weakest conversion gate — the stage where the most applications are
 * lost — and turns it into a concrete "this is the bottleneck, here's the lever"
 * message. Only rates computeFunnel did not withhold count, so nothing is
 * diagnosed below the outcome gate.
 *
 * The fix hints are funnel-stage-specific, not company- or user-specific:
 *   response gate  → the CV/application isn't getting reads — targeting, CV
 *                    relevance, or referrals are the lever.
 *   interview gate → responses aren't converting — screening prep / fit framing.
 *   offer gate     → interviews aren't closing — interview performance / negotiation.
 */
export function diagnoseFunnel(funnel) {
  const gates = [
    {
      stage: 'response', rate: funnel.responseRate, base: funnel.resolved,
      label: 'getting a response',
      lever: 'The application rarely gets read — the lever is upstream of the interview: sharper targeting (apply to fewer, better-fit roles), a more ATS-aligned CV, or a referral to skip the cold pile.',
    },
    {
      stage: 'interview', rate: funnel.interviewRate, base: funnel.reached.responded,
      label: 'converting a response into an interview',
      lever: 'Responses are coming in but stalling at the screen — the lever is screening prep: a tighter recruiter-call narrative and crisp answers to the standard competency screen.',
    },
    {
      stage: 'offer', rate: funnel.offerRate, base: funnel.reached.interview,
      label: 'closing an interview into an offer',
      lever: 'Interviews are happening but not converting — the lever is interview performance and close: STAR-story depth, role-specific cases, and negotiation.',
    },
  ]

  const meaningful = gates.filter(g => g.rate !== null)
  if (meaningful.length === 0) {
    return { hasDiagnosis: false, reason: `Rates withheld: ${funnel.resolved} of ${funnel.reached.applied} sent applications have an answer (or no reply in time), ${funnel.gate} needed.` }
  }

  // The weakest gate (lowest conversion) is the bottleneck. Tie-break toward the
  // EARLIER gate, since fixing an upstream leak unlocks more total volume.
  const ordered = ['response', 'interview', 'offer']
  meaningful.sort((a, b) => a.rate - b.rate || ordered.indexOf(a.stage) - ordered.indexOf(b.stage))
  const weakest = meaningful[0]

  return {
    hasDiagnosis: true,
    bottleneck: weakest.stage,
    rate: weakest.rate,
    base: weakest.base,
    headline: `Your biggest leak is ${weakest.label} (${weakest.rate}% of ${weakest.base}, ${describeSample(weakest.base, funnel.gate).confidence} confidence).`,
    lever: weakest.lever,
    impact: weakest.rate <= 20 ? 'high' : 'medium',
  }
}

/* ───── Archetype sources ───────────────────────────────────────────────────
 *
 * A v2 report states its archetype in the header (`**Archetype:** …`, see
 * modes/scouting.md § Universal header), not in a `| Archetype |` table row;
 * score-history.tsv carries the same value per evaluation. Either feeds the
 * archetype breakdown, so no row falls into "Unknown" when a source has it.
 */

/** The archetype from a report's header line (bold already stripped or not), or null. */
export function archetypeFromReportHeader(content) {
  const plain = String(content ?? '').replace(/\*\*/g, '')
  const m = plain.match(/^[ \t]*(?:Archetype|Arquetipo):[ \t]*(\S[^\n]*)$/im)
  const value = m?.[1].trim()
  return value && !/^(?:—|-|n\/?d|\{.*\})$/i.test(value) ? value : null
}

/**
 * A resolver `(entry) → archetype | null` over score-history rows
 * (parseScoreHistory output): the latest evaluation of the entry's
 * (company, role) with a stated archetype. Pure.
 */
export function buildArchetypeLookup(scoreRows) {
  const byKey = new Map()
  for (const r of scoreRows || []) {
    if (!r.company || !r.role || !r.archetype || r.archetype === 'Unknown') continue
    const key = `${normalizeCompany(r.company)}\t${normalizeRole(r.role)}`
    const prev = byKey.get(key)
    if (!prev || String(r.date) >= String(prev.date)) byKey.set(key, r)
  }
  return (entry) => byKey.get(`${normalizeCompany(entry.company)}\t${normalizeRole(entry.role)}`)?.archetype ?? null
}

/* ───── Enrichment: tracker entry × report data → analysis record ───────────
 *
 * Takes parsed tracker entries and a `loadReport(pathRelToRoot) → reportData`
 * resolver (injected so this stays pure — the CLI supplies a fs-backed one).
 * reportData shape: { archetype, seniority, remote, teamSize, comp, domain,
 * scores: { match, ease }, eligibility, verdict, gaps } — exactly what
 * parseReport in the CLI produces; any field may be null/absent.
 *
 * Each enriched row keeps the raw `score` cell and adds the scoreInfo fields
 * (scoreLabel, priority, match, ease, legacyScore, verdict) and `archetype`
 * (the report's, else `archetypeFor(entry)` — see buildArchetypeLookup).
 * `records` are outcome-stats records (analyzeApplicationOutcomes().records):
 * one per application that was sent. With them, an entry without a record was
 * never sent, whatever its status says.
 */
export function enrichEntries(entries, loadReport, { archetypeFor = null, records = null } = {}) {
  const byNum = records ? new Map(records.map(r => [r.num, r])) : null
  return entries.map(e => {
    const reportRel = reportLinkTarget(e.report)
    const reportData = reportRel && typeof loadReport === 'function'
      ? loadReport(reportRel)
      : null
    const record = byNum?.get(e.num) ?? null
    const outcome = byNum && !record && normalizeStatus(e.status) !== 'evaluated'
      ? 'self_filtered'
      : classifyOutcome(e.status, record)
    const remoteSource = reportData?.remote || e.notes || ''
    const teamSource = reportData?.teamSize || ''
    return {
      ...e,
      normalizedStatus: normalizeStatus(e.status),
      outcome,
      ...(byNum ? { reach: record ? REACH[record.reach.toLowerCase()] ?? 1 : 0 } : {}),
      ...scoreInfo(e.score, reportData),
      archetype: reportData?.archetype || (typeof archetypeFor === 'function' ? archetypeFor(e) : null) || null,
      report: reportData,
      remoteBucket: classifyRemote(remoteSource),
      companySize: classifyCompanySize(teamSource),
    }
  })
}

/* ───── Top-level outcome analysis (consumed by the CLI) ────────────────────
 *
 * `enriched` is the output of enrichEntries. minThreshold gates the whole
 * analysis on having enough post-"Evaluated" rows to be worth reading.
 */
export function analyzeOutcomes(enriched, { minThreshold = 5, today = todayLocal() } = {}) {
  if (!enriched || enriched.length === 0) {
    return { error: 'No applications found in tracker.' }
  }

  const beyondEvaluated = enriched.filter(e => e.normalizedStatus !== 'evaluated')
  if (beyondEvaluated.length < minThreshold) {
    return {
      error: `Not enough data: ${beyondEvaluated.length}/${minThreshold} applications beyond "Evaluated". Keep applying and come back later.`,
      current: beyondEvaluated.length,
      threshold: minThreshold,
    }
  }

  // --- Raw status funnel (kept for backward-compat) + stage-conversion funnel ---
  const funnel = {}
  for (const e of enriched) {
    funnel[e.normalizedStatus] = (funnel[e.normalizedStatus] || 0) + 1
  }
  const conversionFunnel = computeFunnel(enriched)
  const funnelDiagnosis = diagnoseFunnel(conversionFunnel)

  // --- Score by outcome (Priority / Match / Ease / verdict mix per group) ---
  const byOutcome = { positive: [], negative: [], self_filtered: [], pending: [] }
  for (const e of enriched) byOutcome[e.outcome].push(e)
  const scoreComparison = {
    positive: scoreStats(byOutcome.positive),
    negative: scoreStats(byOutcome.negative),
    self_filtered: scoreStats(byOutcome.self_filtered),
    pending: scoreStats(byOutcome.pending),
  }
  const allStats = scoreStats(enriched)

  // --- Archetype breakdown ---
  const archetypeMap = new Map()
  for (const e of enriched) {
    const arch = normalizeArchetype(e.archetype || e.report?.archetype)
    if (!archetypeMap.has(arch)) archetypeMap.set(arch, { total: 0, positive: 0, negative: 0, self_filtered: 0, pending: 0, verdictCount: 0, actionable: 0 })
    const entry = archetypeMap.get(arch)
    entry.total++
    entry[e.outcome]++
    if (e.verdict) {
      entry.verdictCount++
      if (ACTIONABLE_VERDICTS.includes(e.verdict)) entry.actionable++
    }
  }
  const archetypeBreakdown = [...archetypeMap.entries()].map(([archetype, { actionable, ...data }]) => ({
    archetype, ...data,
    resolved: data.positive + data.negative,
    // Null under the outcome gate (docs § 3.7).
    conversionRate: gatedRate(data.positive, data.positive + data.negative),
    // Share of this archetype's rows with a known verdict that are go/stretch/solid.
    actionableRate: pct(actionable, data.verdictCount),
  })).sort((a, b) => b.total - a.total)

  // --- Blocker analysis ---
  const blockerCounts = new Map()
  for (const e of enriched) {
    if (!e.report?.gaps) continue
    for (const gap of e.report.gaps) {
      const type = extractBlockerType(gap)
      if (!type) continue
      blockerCounts.set(type, (blockerCounts.get(type) || 0) + 1)
    }
  }
  const blockerAnalysis = [...blockerCounts.entries()]
    .map(([blocker, frequency]) => ({
      blocker, frequency,
      percentage: Math.round((frequency / enriched.length) * 100),
    }))
    .sort((a, b) => b.frequency - a.frequency)

  // --- Remote policy breakdown ---
  const remoteMap = new Map()
  for (const e of enriched) {
    if (!remoteMap.has(e.remoteBucket)) remoteMap.set(e.remoteBucket, { total: 0, positive: 0, negative: 0, self_filtered: 0, pending: 0 })
    const entry = remoteMap.get(e.remoteBucket)
    entry.total++
    entry[e.outcome]++
  }
  const remotePolicy = [...remoteMap.entries()].map(([policy, data]) => ({
    policy, ...data,
    resolved: data.positive + data.negative,
    // Null under the outcome gate (docs § 3.7).
    conversionRate: gatedRate(data.positive, data.positive + data.negative),
  })).sort((a, b) => b.total - a.total)

  // --- Company size breakdown ---
  const sizeMap = new Map()
  for (const e of enriched) {
    if (!sizeMap.has(e.companySize)) sizeMap.set(e.companySize, { total: 0, positive: 0, negative: 0, self_filtered: 0, pending: 0 })
    const entry = sizeMap.get(e.companySize)
    entry.total++
    entry[e.outcome]++
  }
  const companySizeBreakdown = [...sizeMap.entries()].map(([size, data]) => ({
    size, ...data,
    resolved: data.positive + data.negative,
    // Null under the outcome gate (docs § 3.7).
    conversionRate: gatedRate(data.positive, data.positive + data.negative),
  })).sort((a, b) => b.total - a.total)

  // --- Verdict floor (replaces the v1 numeric score threshold) ---
  const verdictFloor = computeVerdictFloor(enriched)

  // --- Skip-verdict applications actually sent ---
  const skipApplications = enriched.filter(e => e.verdict === 'skip' && reachOf(e) >= 1).length

  // --- Tech stack gaps (from negative + self_filtered outcomes) ---
  const stackGapCounts = new Map()
  for (const e of enriched) {
    if (e.outcome !== 'negative' && e.outcome !== 'self_filtered') continue
    if (!e.report?.gaps) continue
    for (const gap of e.report.gaps) {
      const techs = (gap.description || '').match(/\b(JavaScript|TypeScript|Python|Ruby|Java|Go|Rust|Node\.?js|React|Angular|Vue\.?js|Django|Flask|Rails|PHP|Laravel|Symfony|Kotlin|Swift|C\+\+|C#|\.NET|MongoDB|MySQL|PostgreSQL|Redis|GraphQL|REST|AWS|GCP|Azure|Docker|Kubernetes|Terraform|Supabase|Inngest|React Native)\b/gi)
      if (techs) {
        for (const tech of techs) {
          const normalized = tech.charAt(0).toUpperCase() + tech.slice(1)
          stackGapCounts.set(normalized, (stackGapCounts.get(normalized) || 0) + 1)
        }
      }
    }
  }
  const techStackGaps = [...stackGapCounts.entries()]
    .map(([skill, frequency]) => ({ skill, frequency }))
    .sort((a, b) => b.frequency - a.frequency)
    .slice(0, 15)

  // --- Recommendations ---
  const recommendations = buildOutcomeRecommendations({
    funnelDiagnosis, conversionFunnel, blockerAnalysis, techStackGaps,
    verdictFloor, skipApplications, archetypeBreakdown, remotePolicy, enriched,
  })

  const dates = enriched.map(e => e.date).filter(Boolean).sort()

  return {
    metadata: {
      total: enriched.length,
      dateRange: { from: dates[0], to: dates[dates.length - 1] },
      analysisDate: today,
      byOutcome: {
        positive: enriched.filter(e => e.outcome === 'positive').length,
        negative: enriched.filter(e => e.outcome === 'negative').length,
        self_filtered: enriched.filter(e => e.outcome === 'self_filtered').length,
        pending: enriched.filter(e => e.outcome === 'pending').length,
      },
    },
    funnel,
    conversionFunnel,
    funnelDiagnosis,
    // Share of all applications with a known verdict that are go/stretch/solid.
    actionableRate: allStats.actionableRate,
    verdictMix: allStats.verdicts,
    scoreComparison,
    archetypeBreakdown,
    blockerAnalysis,
    remotePolicy,
    companySizeBreakdown,
    verdictFloor,
    skipApplications,
    techStackGaps,
    recommendations,
  }
}

/* ───── Verdict floor ───────────────────────────────────────────────────────
 *
 * The worst verdict (VERDICT_ORDER) among applications that actually
 * PROGRESSED (responded / interview / offer), and how many resolved
 * applications without progress sit below it. A band from the verdict, never a cut-off on a number
 * (docs/scoring-v2.md §9). Rows without a derivable verdict (legacy cells
 * with no v2 report) are left out.
 *
 *   { lowest, lowestLabel, progressedCount, progressedVerdicts, belowFloor, reasoning }
 */
export function computeVerdictFloor(enriched) {
  const progressed = enriched.filter(e => reachOf(e) >= 2 && e.verdict)
  const progressedVerdicts = emptyVerdicts()
  for (const e of progressed) progressedVerdicts[e.verdict]++
  if (progressed.length === 0) {
    return {
      lowest: null, lowestLabel: null, progressedCount: 0, progressedVerdicts, belowFloor: 0,
      reasoning: 'No application with a known verdict has progressed past "Applied" yet.',
    }
  }
  const lowest = progressed.reduce((lo, e) => (verdictRank(e.verdict) < verdictRank(lo) ? e.verdict : lo), progressed[0].verdict)
  const belowFloor = enriched.filter(e =>
    e.verdict && e.outcome === 'negative' && reachOf(e) === 1 && verdictRank(e.verdict) < verdictRank(lowest)).length
  const lowestLabel = VERDICT_LABELS[lowest]
  return {
    lowest,
    lowestLabel,
    progressedCount: progressed.length,
    progressedVerdicts,
    belowFloor,
    reasoning: `Every application that progressed (${progressed.length}) was verdict ${lowestLabel} or better; ${belowFloor} with a lower verdict have not.`,
  }
}

/* ───── Recommendation assembly ─────────────────────────────────────────────
 *
 * The funnel diagnosis leads (it's the highest-leverage "where am I losing
 * applications" signal); the existing blocker/threshold/archetype/remote
 * heuristics follow.
 */
export function buildOutcomeRecommendations({
  funnelDiagnosis, conversionFunnel, blockerAnalysis, techStackGaps, verdictFloor,
  skipApplications = 0, archetypeBreakdown, remotePolicy, enriched,
}) {
  const recommendations = []

  // 0. Funnel bottleneck — the highest-leverage move, so it leads.
  if (funnelDiagnosis?.hasDiagnosis) {
    recommendations.push({
      action: funnelDiagnosis.headline,
      reasoning: funnelDiagnosis.lever,
      impact: funnelDiagnosis.impact,
    })
  }

  // 1. Geo-restriction.
  const geoBlocker = blockerAnalysis.find(b => b.blocker === 'geo-restriction')
  if (geoBlocker && geoBlocker.percentage >= 20) {
    recommendations.push({
      action: `Tighten location filters in user/portals.yml -- ${geoBlocker.percentage}% of applications hit a geo-restriction blocker`,
      reasoning: `${geoBlocker.frequency} of ${enriched.length} offers are location-restricted. These are wasted evaluation effort.`,
      impact: 'high',
    })
  }

  // 2. Stack mismatch.
  const stackBlocker = blockerAnalysis.find(b => b.blocker === 'stack-mismatch')
  if (stackBlocker && stackBlocker.percentage >= 15) {
    const topGaps = techStackGaps.slice(0, 3).map(g => g.skill).join(', ')
    recommendations.push({
      action: `Filter out roles requiring ${topGaps} as primary stack -- ${stackBlocker.percentage}% hit stack mismatch`,
      reasoning: `Core stack gaps (${topGaps}) are the most common technical blockers in negative outcomes.`,
      impact: 'high',
    })
  }

  // 3. Verdict floor — where effort stops paying off (needs the outcome gate,
  //    ≥3 progressed applications and ≥2 below the floor to be more than noise).
  const overall = describeSample(conversionFunnel?.resolved ?? 0, OUTCOME_GATES.minResolved)
  if (overall.sufficient && verdictFloor?.lowest && verdictFloor.progressedCount >= 3 && verdictFloor.belowFloor >= 2) {
    const label = verdictFloor.lowestLabel
    recommendations.push({
      action: `Focus PDFs and applications on verdict ${label} or better -- every application that progressed was ${label} or better`,
      reasoning: `${verdictFloor.progressedCount} applications progressed, none below ${label}; ${verdictFloor.belowFloor} with a lower verdict have not.`,
      impact: 'medium',
    })
  }

  // 3b. Applications sent to Skip-verdict listings (the grid recommends against them).
  if (skipApplications >= 2) {
    recommendations.push({
      action: `Stop applying to Poor fit roles -- ${skipApplications} applications went to listings the verdict grid says not to apply to`,
      reasoning: 'Skip means the role is not worth applying to on Match and Ease; that effort is better spent on go / stretch / solid listings.',
      impact: 'medium',
    })
  }

  // 4. Best archetype (a rate exists only past the gate).
  const bestArchetype = archetypeBreakdown.filter(a => a.conversionRate !== null).sort((a, b) => b.conversionRate - a.conversionRate)[0]
  if (bestArchetype && bestArchetype.conversionRate > 0) {
    recommendations.push({
      action: `Double down on "${bestArchetype.archetype}" roles (${bestArchetype.conversionRate}% of ${bestArchetype.resolved} got a reply)`,
      reasoning: `${bestArchetype.positive} of ${bestArchetype.resolved} resolved applications in this archetype got a reply or further (${describeSample(bestArchetype.resolved, OUTCOME_GATES.minResolved).confidence} confidence).`,
      impact: 'medium',
    })
  }

  // 5. Worst remote policy.
  const worstRemote = remotePolicy.filter(r => r.conversionRate === 0)[0]
  if (worstRemote) {
    recommendations.push({
      action: `Avoid "${worstRemote.policy}" roles (0 of ${worstRemote.resolved} resolved applications got a reply)`,
      reasoning: `None of the ${worstRemote.resolved} resolved applications with "${worstRemote.policy}" policy led to progress (${describeSample(worstRemote.resolved, OUTCOME_GATES.minResolved).confidence} confidence).`,
      impact: 'medium',
    })
  }

  return recommendations
}
