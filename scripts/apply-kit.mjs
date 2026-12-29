#!/usr/bin/env node
/**
 * apply-kit.mjs — "is this application ready to send, and what's missing?"
 *
 * Applying *well* to one listing means several artifacts need to exist for that
 * `company + role`, each produced by a different existing mode. Nothing assembles
 * them into a single readiness view. This CLI is that orchestrator. It is strictly
 * READ-ONLY: it inspects what is on disk and reports a readiness checklist with the
 * exact next action for each gap — it GENERATES nothing and SUBMITS nothing. The
 * Ethical-Use rule in CLAUDE.md (never auto-submit) holds by construction.
 *
 * It resolves the on-disk facts for one listing, then hands them to the pure,
 * unit-tested scripts/lib/apply-kit-core.mjs for all status/verdict/ranking logic.
 * This file is only I/O + invocation.
 *
 * Artifacts inspected (mode that fills each gap in parens):
 *   • Scouting report   reports/tier-{1..4}/{Company} - {Role}.md      (scouting)
 *   • Tailored CV       output/cv-…{company}…-{date}.{pdf,html}        (pdf)
 *   • Drafted answers   interview-prep/{Company} - {Role}.md           (apply)
 *   • Company research  data/companies/{slug}.md  (+ freshness)        (deep)
 *   • Outreach plan     rows in data/outreach.md matching the company  (contacto)
 *   • Story bank        interview-prep/story-bank.md (supporting note) (interview-prep)
 *
 * Run:
 *   node scripts/apply-kit.mjs "Acme" "Strategy Analyst"     readiness for one listing
 *   node scripts/apply-kit.mjs --company "Acme" --role "..."  explicit flags (role optional)
 *   node scripts/apply-kit.mjs "Acme" "..." --json            structured JSON (frontend/scripts)
 *   node scripts/apply-kit.mjs "Acme" "..." --write           also write reports/kits/{slug}-{role}.md
 *   node scripts/apply-kit.mjs "Acme" "..." --out PATH        write to an explicit path
 *   node scripts/apply-kit.mjs --all                          readiness for every Applied/Evaluated listing
 *   node scripts/apply-kit.mjs --all --json                   the same, as JSON
 *
 * Exit code: 0 if the (single) kit is ready-to-send, 1 if blocked. `--all` always 0.
 */

import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { slugify, resolveSlug, freshness, validateArtifact, parseFrontmatter } from './lib/company-research-core.mjs'
import { parseStoryBank, validateBank } from './lib/story-bank.mjs'
import { parseLog, collapse } from './outreach-cadence.mjs'
import { classifyContact } from './outreach-core.mjs'
import { assembleKit, renderKit, atsSidecarName, cvFactsFromFiles, normToken, pickArtifactFile, pickCvFile } from './lib/apply-kit-core.mjs'
import { parseAppRow, normalizeStatus } from './lib/tracker-core.mjs'
import { todayLocal } from './lib/status-ledger.mjs'
import { dataRootFor } from './lib/data-root.mjs'

// Personal files come from the data root ($STARPATH_DATA, private/, or this checkout).
const ROOT = dataRootFor(dirname(dirname(fileURLToPath(import.meta.url))))
const REPORTS_DIR = join(ROOT, 'reports')
const OUTPUT_DIR = join(ROOT, 'output')
const PREP_DIR = join(ROOT, 'interview-prep')
const COMPANIES_DIR = join(ROOT, 'data', 'companies')
const STORY_BANK = join(PREP_DIR, 'story-bank.md')
const OUTREACH_FILE = join(ROOT, 'data', 'outreach.md')
const APPLICATIONS_FILE = join(ROOT, 'data', 'applications.md')
const KITS_DIR = join(REPORTS_DIR, 'kits')
const TIER_DIRS = ['tier-1', 'tier-2', 'tier-3', 'tier-4']

/* ───── CLI args ───────────────────────────────────────────────────────────────*/
const argv = process.argv.slice(2)
const has = (f) => argv.includes(f)
const getVal = (flag) => {
  const i = argv.indexOf(flag)
  return i !== -1 && argv[i + 1] !== undefined ? argv[i + 1] : null
}
const asJson = has('--json')
const doAll = has('--all')
const doWrite = has('--write') || getVal('--out') !== null
const explicitOut = getVal('--out')

// Positional args = the first non-flag tokens (company, role). Flags --company/--role win.
const positionals = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a.startsWith('--')) {
    // Skip the value of value-taking flags so it isn't read as a positional.
    if (a === '--company' || a === '--role' || a === '--out') i++
    continue
  }
  positionals.push(a)
}
const company = getVal('--company') || positionals[0] || null
const role = getVal('--role') || positionals[1] || null

function read(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

/* ───── Fact resolvers (the only place that touches disk) ──────────────────────*/

// 1. Scouting report: tier-1..4 "{Company} - {Role}.md", exact match first.
function resolveReport(co, ro) {
  const files = TIER_DIRS.flatMap((t) => {
    const dir = join(REPORTS_DIR, t)
    return existsSync(dir) ? readdirSync(dir).map((f) => `reports/${t}/${f}`) : []
  })
  const path = pickArtifactFile(files, co, ro)
  return path ? { exists: true, path, tier: Number(/tier-(\d)/.exec(path)[1]) } : { exists: false }
}

// 2. Tailored CV: output/cv-{candidate}-{company}[-{role}]-{date}.{pdf,html},
//    the newest one for this role. Without the role in the name, a company with
//    several applications on file makes it a guess, and the check says so.
//    Then read the ATS-coverage sidecar pdf mode wrote next to the CV
//    (cv-….ats.json) so the readiness verdict reflects whether the CV is actually
//    tailored to this role — not just that some PDF exists. No sidecar → the CV
//    reads as ATS-unverified (stale), which honestly nudges a re-tailor. All the
//    matching and fact-shaping logic lives in the pure apply-kit-core.
function resolveCv(co, ro) {
  if (!existsSync(OUTPUT_DIR)) return { exists: false }
  const cv = pickCvFile(readdirSync(OUTPUT_DIR), co, ro)
  if (!cv) return { exists: false }
  const cvFile = cv.file
  const otherRoles = ro && parseApplications(read(APPLICATIONS_FILE))
    .some((a) => normToken(a.company) === normToken(co) && normToken(a.role) !== normToken(ro))
  const cvPath = `output/${cvFile}`
  // The sidecar shares the CV's stem with a .ats.json extension. A PDF and its
  // HTML twin produce the same sidecar name, so a coverage record written for
  // either is found.
  const sidecarRel = atsSidecarName(cvPath)
  const sidecarAbs = join(ROOT, sidecarRel)
  const sidecarText = existsSync(sidecarAbs) ? readFileSync(sidecarAbs, 'utf8') : null
  return cvFactsFromFiles({ exists: true, path: cvPath, sidecarText, roleUncertain: Boolean(otherRoles && !cv.roleNamed) })
}

// 3. Drafted answers: interview-prep/{Company} - {Role}.md (mirrors report naming).
function resolveAnswers(co, ro) {
  if (!existsSync(PREP_DIR)) return { exists: false }
  const file = pickArtifactFile(readdirSync(PREP_DIR), co, ro)
  return file ? { exists: true, path: `interview-prep/${file}` } : { exists: false }
}

// 4. Company research: data/companies/{slug}.md + freshness via company-research-core.
function resolveResearch(co) {
  const slug = resolveSlug(co, existsSync(COMPANIES_DIR) ? readdirSync(COMPANIES_DIR).map((f) => f.replace(/\.md$/, '')) : [])
  const rel = `data/companies/${slug}.md`
  const abs = join(COMPANIES_DIR, `${slug}.md`)
  if (!existsSync(abs)) return { exists: false }
  const content = readFileSync(abs, 'utf8')
  const v = validateArtifact(content, { expectedSlug: slug })
  const f = freshness(parseFrontmatter(content), todayLocal())
  return { exists: true, path: rel, state: f.state, ageDays: f.ageDays, valid: v.ok }
}

// 5. Outreach: rows in data/outreach.md whose company matches. Collapse to per-
//    contact records and count contacts + total touches + the most recent touch.
function resolveOutreach(co) {
  if (!existsSync(OUTREACH_FILE)) return {}
  const targetCo = normToken(co)
  const rows = collapse(parseLog(read(OUTREACH_FILE)))
    .filter((r) => normToken(r.company) === targetCo)
  if (rows.length === 0) return {}
  let touches = 0
  let lastTouch = null
  for (const r of rows) {
    touches += Number.isFinite(r.touches) ? r.touches : 1
    if (r.lastTouch && (!lastTouch || r.lastTouch > lastTouch)) lastTouch = r.lastTouch
  }
  return { contacts: rows.length, touches, lastTouch }
}

// 6. Story bank: a cross-listing supporting signal (count + health + gap count).
function resolveStoryBank() {
  if (!existsSync(STORY_BANK)) return { exists: false }
  const report = validateBank(parseStoryBank(readFileSync(STORY_BANK, 'utf8')))
  return {
    exists: true,
    storyCount: report.storyCount,
    ok: report.ok,
    gaps: Array.isArray(report.gaps) ? report.gaps.length : 0,
  }
}

function gatherFacts(co, ro) {
  return {
    report: resolveReport(co, ro),
    cv: resolveCv(co, ro),
    answers: resolveAnswers(co, ro),
    research: resolveResearch(co),
    outreach: resolveOutreach(co),
    storyBank: resolveStoryBank(),
  }
}

/* ───── --all: every Applied/Evaluated listing from applications.md ────────────*/

// The applications in applications.md as { company, role, status }. We use this
// only to enumerate listings; the per-listing readiness comes from the artifact
// files, not this table.
function parseApplications(content) {
  return content.split('\n').map(parseAppRow).filter((r) => r && r.company)
    .map((r) => ({ company: r.company, role: r.role || '', status: normalizeStatus(r.status).status }))
}

/* ───── Emit ───────────────────────────────────────────────────────────────────*/

function buildOne(co, ro) {
  const facts = gatherFacts(co, ro)
  const kit = assembleKit({ company: co, role: ro || '', slug: slugify(co) }, facts)
  return kit
}

function usage(msg) {
  if (msg) process.stderr.write(`${msg}\n`)
  process.stderr.write(
    'usage: apply-kit.mjs "<company>" ["<role>"] [--json] [--write|--out PATH]\n' +
    '       apply-kit.mjs --all [--json]\n'
  )
  process.exit(2)
}

if (doAll) {
  // Rejected, discarded and answered applications have nothing left to prepare.
  const apps = parseApplications(read(APPLICATIONS_FILE)).filter((a) => ['Evaluated', 'Applied'].includes(a.status))
  const kits = apps.map((a) => buildOne(a.company, a.role))
  if (asJson) {
    process.stdout.write(JSON.stringify({ count: kits.length, kits }, null, 2) + '\n')
    process.exit(0)
  }
  if (kits.length === 0) {
    process.stdout.write('No Evaluated or Applied listings in data/applications.md to check.\n')
    process.exit(0)
  }
  // Compact roster: one line per listing, least-ready first.
  const rank = { blocked: 0, 'sendable-with-gaps': 1, ready: 2 }
  kits.sort((a, b) => (rank[a.verdict] - rank[b.verdict]) || (a.completeness - b.completeness))
  process.stdout.write('Application-kit readiness — Evaluated and Applied listings\n')
  process.stdout.write('─'.repeat(64) + '\n')
  for (const k of kits) {
    const mark = k.verdict === 'ready' ? '✓' : k.verdict === 'blocked' ? '✗' : '○'
    const title = (k.role ? `${k.company} — ${k.role}` : k.company).slice(0, 42).padEnd(42)
    const pct = String(Math.round(k.completeness * 100)).padStart(3)
    const nextHint = k.topAction ? `→ ${k.topAction.mode}` : 'ready to send'
    process.stdout.write(`${mark} ${title} ${pct}%  ${nextHint}\n`)
  }
  process.exit(0)
}

// Single-listing mode.
if (!company) usage('Provide a company (and optionally a role).')

const kit = buildOne(company, role)

if (asJson) {
  process.stdout.write(JSON.stringify(kit, null, 2) + '\n')
  process.exit(kit.readyToSend ? 0 : 1)
}

const markdown = renderKit(kit)

if (doWrite) {
  const slugRole = role ? `-${slugify(role)}` : ''
  const outPath = explicitOut
    ? (explicitOut.startsWith('/') ? explicitOut : join(ROOT, explicitOut))
    : join(KITS_DIR, `${slugify(company)}${slugRole}.md`)
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, markdown, 'utf8')
  const rel = outPath.startsWith(ROOT) ? outPath.slice(ROOT.length + 1) : outPath
  process.stdout.write(`Wrote readiness kit to ${rel}\n`)
} else {
  process.stdout.write(markdown)
}

process.exit(kit.readyToSend ? 0 : 1)
