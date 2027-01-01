// Compact-bundle eval spawns — token-cost lever 3 (TODO.md).
//
// Every per-listing scouting evaluation the app fires used to go through the
// `/career-ops …` slash command, which makes each headless worker load the
// full skill router + CLAUDE.md + modes/*.md before it reads a single JD.
// The batch runner already solved this: batch/batch-prompt.md is the compact,
// self-contained eval bundle (parity-pinned against modes/_shared.md by
// scripts/batch-prompt-parity.test.mjs), passed via --append-system-prompt-file
// so the worker starts with the rubric already in its system prompt.
//
// This module routes the frontend's eval spawns through that same bundle:
//   - `claudeEvalArgs` mirrors `claudeArgs` (spawnFormat.ts) but adds
//     `--append-system-prompt-file <bundle>`. Call sites use
//     `claudeEvalArgsResolved`, which asks main for the effective file first
//     (`prompt:resolve` → scripts/lib/overrides.mjs: the user's private
//     override of batch/batch-prompt.md, or a composed copy with their
//     append file). Any failure falls back to the repo-relative default,
//     which works because shell:spawn runs with cwd = repoPath.
//   - The prompt builders below carry only the per-run task framing (which
//     URLs, which deviations from the bundle's default pipeline); the rubric,
//     data-write contracts, and score-listing.mjs delegation come from the
//     bundle.
//   - The bundle's {{PLACEHOLDERS}} arrive unresolved: both the batch runner
//     and the desktop app pass the file verbatim (a byte-identical system
//     prompt across spawns is what makes prompt caching work — lever 4), so
//     every prompt built here states the URL/date/id values in the task
//     message (the bundle documents this contract in its "Unresolved
//     placeholders" note).
//
// Not routed through here: Tailor CV / Draft Application / Prep Application
// and `/career-ops positioning` — those are different modes, not scouting
// evaluations, and still need their own mode files.

import { localToday } from './today'
import { ipc } from '@/lib/ipc'
import { NON_INTERACTIVE_SUFFIX, WORKER_FLAG, modelArg, type ClaudeModel } from '@/lib/spawnFormat'

/** Repo-relative path to the compact scouting-eval bundle. */
export const COMPACT_EVAL_BUNDLE = 'batch/batch-prompt.md'

// Re-exported for API stability — call sites import the alias type from here.
export type { ClaudeModel }

/**
 * Args for a non-interactive Claude eval spawn that loads the compact bundle
 * as its system prompt instead of routing through the `/career-ops` skill.
 * Same flag set as `claudeArgs` otherwise (stream-json for the activity
 * panel), as worker kind `eval-app`: main swaps the marker for the derived
 * least-privilege flags (reports, scouting TSVs, score/cache rows and the
 * pipeline inbox; no user/ or tracker writes).
 *
 * Prompt caching (token-cost lever 4): the bundle is passed verbatim — a
 * byte-identical system prompt across spawns is what lets the API prompt
 * cache serve repeat evals. `--exclude-dynamic-system-prompt-sections`
 * (keeps git-status churn out of the default system prompt) is added by main
 * at spawn time, only when the installed CLI lists it (`withCacheFlag`,
 * lib/cacheFlag.ts): an unknown flag would fail every spawn on older CLIs.
 * The batch runner feature-detects it the same way.
 */
export function claudeEvalArgs(
  taskPrompt: string,
  model?: ClaudeModel,
  promptFile: string = COMPACT_EVAL_BUNDLE,
): string[] {
  return [
    WORKER_FLAG, 'eval-app',
    '--output-format', 'stream-json',
    '--verbose',
    '--append-system-prompt-file', promptFile,
    ...(model ? ['--model', modelArg(model)] : []),
    '-p',
    taskPrompt + NON_INTERACTIVE_SUFFIX,
  ]
}

/**
 * The file main resolved for a system prompt, or the repo-relative default
 * when it answered nothing usable (null outside Electron, an error, a
 * non-string). Pure, so the fallback rule is testable.
 */
export function pickPromptFile(resolved: unknown, fallback: string): string {
  return typeof resolved === 'string' && resolved.trim() !== '' ? resolved : fallback
}

/** Effective eval bundle path (private override applied); never throws. */
export async function resolveEvalBundle(): Promise<string> {
  try {
    return pickPromptFile(await ipc.prompt.resolve(COMPACT_EVAL_BUNDLE), COMPACT_EVAL_BUNDLE)
  } catch {
    return COMPACT_EVAL_BUNDLE
  }
}

/** `claudeEvalArgs` with the bundle resolved through overrides first. */
export async function claudeEvalArgsResolved(taskPrompt: string, model?: ClaudeModel): Promise<string[]> {
  return claudeEvalArgs(taskPrompt, model, await resolveEvalBundle())
}

/**
 * Best-effort refresh of the generated CV summary the bundle reads instead
 * of the full user/cv.md (the second half of token-cost lever 3). The script
 * is mtime-gated (regenerates only when user/cv.md or user/profile.yml is
 * newer than the artifact) and zero-token. Fire-and-forget from call sites:
 * it finishes in milliseconds while the Claude CLI is still booting, and the
 * bundle documents the fallback (workers read user/cv.md when
 * batch/cv-summary.md is missing), so a failure here is never fatal.
 */
export function refreshCvSummary(): Promise<void> {
  return ipc.run('node', ['scripts/cv-summary.mjs', '--if-stale'])
    .then(() => undefined)
    .catch(() => undefined)
}

/**
 * Clear worker scratch older than a day from batch/work/ before an eval spawn
 * (scripts/sweep-batch-work.mjs). The batch runner deletes each worker's files;
 * the app's spawns left theirs behind. Fire-and-forget like refreshCvSummary.
 */
export function sweepBatchWork(): Promise<void> {
  return ipc.run('node', ['scripts/sweep-batch-work.mjs'])
    .then(() => undefined)
    .catch(() => undefined)
}

/**
 * A batch id unique to this run (`pipeline-filter-20261021-135402`): workers
 * name their batch/work/ scratch after it, and a fixed id let a run open the
 * files an earlier run had left under the same names.
 */
export function runBatchId(base: string, now: Date = new Date()): string {
  const iso = now.toISOString()
  return `${base}-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`
}

export function todayISO(): string {
  return localToday()
}

// ─── Shared prompt fragments ─────────────────────────────────────────────────

/** Supplies the values the bundle's unresolved placeholders would carry. */
function preamble(batchId: string, today: string): string {
  return (
    'Run the scouting-evaluation pipeline defined in the system prompt (the compact eval bundle). ' +
    `Its placeholders are unresolved in this desktop path — use these values: Date: ${today}. Batch ID: ${batchId}. ` +
    'No pre-fetched JD file exists; fetch each JD from its URL with `node scripts/fetch-posting.mjs \'<url>\'` (single-quote the URL; exit 2 = closed, stop; exit 3 → read the posting check’s saved file, else WebFetch; § Untrusted content). ' +
    RESERVE_NUM
  )
}

// Row numbers are claimed, never read off the tracker: two evaluations
// running at once would otherwise pick the same next number. The claim is an
// O_EXCL sentinel (scripts/reserve-report-num.mjs); merge-scouting keeps a
// reserved number and releases it once merged.
const RESERVE_NUM =
  'Before writing each listing’s scouting TSV, run `node scripts/reserve-report-num.mjs` and use the number it ' +
  'prints as that listing’s {num} (in the TSV, its file name and its report link); never derive {num} from data/scouting.md. ' +
  'With several listings to write, claim them all in one call: `node scripts/reserve-report-num.mjs --count <N>` prints N numbers, one per line. '

// Compact restatement of modes/pipeline.md § Step 2c (relevance gate) +
// § Step 2c.1 (multi-variant collapse), so inbox/batch triage doesn't need to
// load the mode file. Criteria are generic system rules — user specifics
// (archetypes, red flags, reachable set) are read from user/* at run time.
const RELEVANCE_GATE =
  'apply the relevance gate BEFORE scoring — DISCARD a listing if ANY of: ' +
  '(a) off-archetype: its core day-to-day maps to none of the archetypes in user/_profile.md ' +
  '(quota-carrying sales, pure support, pure logistics/delivery, clinical, legal, pure software engineering, ' +
  'pure finance/audit all count as off-archetype unless named in the archetypes); ' +
  '(b) wrong seniority: 5+ YoE required, or Senior/Lead/Principal/Director/Manager-with-reports title ' +
  '(internships, graduate programmes, and 0-3 YoE roles stay in); ' +
  '(c) excluded domain (defense, oil & gas, gambling, adult, MLM, predatory lending, tobacco — unless opted in via user/_profile.md); ' +
  '(d) disclosed poverty wage that its role type\'s pay policy discards: write the comp, tax, city and is_intern inputs to a batch/work/ JSON file and run ' +
  '`node scripts/score-listing.mjs --input <that file> --salary-only`; discard only when it returns `pay.poverty_discard: true` ' +
  '(user/profile.yml → scoring.pay_by_role_type set to `score` keeps the listing and scores its low pay); ' +
  '(e) matches a stated red flag in user/_profile.md, unless that flag is about one of the walls in the next sentence. ' +
  'Work-authorisation, location, language, start-date, duration and graduation walls are NOT discards: ' +
  'they are the eligibility gate, even when the user’s files list one as a red flag. Never discard for a wall, never add one ' +
  'as a second reason, and never let one tip a borderline listing out: judge the role as if the dates fitted. Run the gate first (`node scripts/score-listing.mjs --eligibility-only`); ' +
  'a red listing is still logged as Blocked with its reason: when the gate says `scored: true` (the profile scores ' +
  'through that wall) score its Match/Ease as usual, otherwise it gets no Match/Ease; no report either way. An amber one is ' +
  'scored normally with its recruiter question recorded. ' +
  'Borderline = DISCARD: the bar for inclusion is a one-sentence, JD-cited reason why the role fits an archetype. ' +
  'Move each discard to the "## Filtered Out" section of data/pipeline.md as ' +
  '`- [!] FILTERED | URL | Company | Role | reason` — never score it, never write score-history/scouting rows for it. ' +
  'If one company posts the same intake under many sub-flavor titles (≥6 surviving URLs for one ' +
  'company+archetype+level+region group), collapse them and score ONE master, noting the variant count. ' +
  'The survivor count is a result, not a target — flag it in the run summary if <5% or >80% survive. '

// The cheap half of the gate: most of a big inbox is out on its title alone, and
// opening each posting to find that out is what makes a run expensive.
const TITLE_PASS =
  '(0) title pass, before opening ANY posting: run `node scripts/tick-pipeline.mjs --titles` (one line per pending listing: ' +
  'id | company | title | place), read user/_profile.md and user/profile.yml, and discard straight away every listing whose title ' +
  'alone shows it is not for this person: another profession, a senior or people-manager level, an excluded domain, or a required ' +
  'language they do not speak. Keep a listing whose title could be a good fit or is too vague to tell (a graduate programme, a plain ' +
  '"internship"); a start date or year in the title is never a reason to discard. Write the discards to `batch/work/<batch id>-discards.json` as `{"<short reason>": ["<id>", …]}` and run ' +
  '`node scripts/tick-pipeline.mjs --discard <that file>` once: it moves them to Filtered Out. ' +
  'Then process every listing still pending; there is no cap: '

// A posting no rung can read (a site that answers 403 to every script, an
// application form with no JD) used to be re-fetched by every run, then left
// pending with a note. Now it is parked for a person with a browser
// (scripts/browser-read.mjs: out of the Pending inbox, one Messages alert);
// the bundle's "Postings only a browser can read" rule says the same.
// Lines an earlier run left with a NOT EVALUATED note keep the 7-day skip.
const UNREADABLE =
  'A pending URL whose job description you cannot read (fetch-posting exits 3, the posting check saved no job text, ' +
  'and WebFetch fails, answers 403 or is blocked) needs a person with a browser: run ' +
  '`node scripts/browser-read.mjs park --url \'<url>\' --company "<Company>" --role "<Role>" --why "<why, in a few words>"` ' +
  'once and move on (it takes the line out of Pending and asks the user to read it); never guess a score for it and ' +
  'never try to get around the site’s bot protection. ' +
  'Skip any pending line that still carries an older NOT EVALUATED note dated within the last 7 days, without fetching it; ' +
  'try an older one once more and park it if it still fails. ' +
  'A pending line whose note says `JD saved: <path>` was read in a browser by a person: read that file as its job ' +
  'description instead of fetching the URL (§ Postings only a browser can read). '

// One run, many listings: the per-listing commands take them all at once, so
// the run doesn't spend one turn (and one re-read of its context) per row.
const MANY_LISTINGS =
  'Write the score rows of all scored listings into ONE array file (`batch/work/<batch id>-rows.json`, one ' +
  '`{score_history, report_summary}` object per listing) and add them with a single ' +
  '`node scripts/append-score-rows.mjs --input` call, and their scouting lines into ONE ' +
  '`batch/scouting-additions/<batch id>.tsv` (one 12-column line per listing). '

/**
 * Bundle steps the prompts below point at, by title. Never by number: the bundle
 * is renumbered now and then, and "skip Step 5" once came to mean the scoring
 * step. evalSpawn.test.ts checks that each is a heading of batch-prompt.md.
 */
export const BUNDLE_STEPS = {
  duplicate: 'Duplicate check',
  report: 'Write the report',
  writes: 'Data writes',
} as const

const NO_REPORT_DEVIATION =
  `DEVIATION — score only: skip the bundle’s “${BUNDLE_STEPS.report}” step entirely (write NO report file under reports/ and no jds/ copy); ` +
  `the report column in the scouting TSV is \`—\`. Every other step still applies, the score-listing.mjs computation and all of “${BUNDLE_STEPS.writes}” included. `

// The bundle's rule, restated short: triage is where a listing would otherwise
// be thrown away on a company + title match alone.
const DUPLICATES =
  `skip duplicates by the bundle’s “${BUNDLE_STEPS.duplicate}” rule: only the same posting scored less than 6 months ago, ` +
  'or the same company + role + city scored less than 30 days ago (a data/dedup-index.tsv hit is only the cue to compare ' +
  'url, location and date in data/score-history.tsv); another city, or a role that came back after 30 days under a new URL, is evaluated'

// The words the bundle's duplicate check and re-score anchoring look for.
const REEVALUATE =
  'Notes: Re-evaluation requested by the user. This listing was scored before: do not skip it as a duplicate, score it again now. '

const MERGE_STEP =
  'After the last evaluation, run `node scripts/merge-scouting.mjs` to fold the scouting TSVs into ' +
  'data/scouting.md (never edit data/scouting.md or data/applications.md directly). '

// ─── Prompt builders ─────────────────────────────────────────────────────────

/**
 * AddListingModal fast path: score one pasted URL into the Database, no
 * prose report. (Reports are opt-in later from the Database row popover.)
 * `reevaluate`: the user asked to score an already-evaluated listing again;
 * without it the bundle skips a known listing as a duplicate.
 */
export function scoreOnlyEvalPrompt(
  url: string,
  { today = todayISO(), reevaluate = false }: { today?: string; reevaluate?: boolean } = {},
): string {
  return (
    preamble(runBatchId('add-listing'), today) +
    `Evaluate this single listing: ${url}. ` +
    (reevaluate ? REEVALUATE : '') +
    NO_REPORT_DEVIATION +
    MERGE_STEP +
    'If the URL is queued in data/pipeline.md, mark it [x] done there. ' +
    'The user will trigger a prose report later from the Database if the score justifies it.'
  )
}

/**
 * Pipeline-inbox triage for one URL: title filters + relevance gate first,
 * then a score-only evaluation if it survives.
 */
export function inboxEvalPrompt(url: string, today: string = todayISO()): string {
  return (
    preamble(runBatchId('inbox-eval'), today) +
    `Triage this single inbox URL: ${url}. ` +
    `First apply the user/portals.yml title filters and ${DUPLICATES}. Then ` +
    RELEVANCE_GATE +
    'If it survives, evaluate it through the system-prompt pipeline. ' +
    NO_REPORT_DEVIATION +
    MERGE_STEP +
    'Finally mark the URL [x] in data/pipeline.md (or leave it in Filtered Out if discarded). If no rung can read ' +
    'its job description, park it with `node scripts/browser-read.mjs park` (§ Postings only a browser can read) ' +
    'instead of marking it.'
  )
}

/**
 * "Filter to Database": gate + score-only eval for every pending inbox URL.
 * Nothing lands under reports/ — the dimensional row in the Database is the
 * entire output of this path.
 */
export function filterAllPrompt(today: string = todayISO()): string {
  return (
    preamble(runBatchId('pipeline-filter'), today) +
    'Work through the whole pending inbox in data/pipeline.md: ' +
    TITLE_PASS +
    UNREADABLE +
    MANY_LISTINGS +
    `(1) apply the user/portals.yml title filters and ${DUPLICATES}; ` +
    '(2) ' + RELEVANCE_GATE +
    '(3) evaluate each SURVIVING listing through the system-prompt pipeline. ' +
    NO_REPORT_DEVIATION +
    '(4) mark each scored URL [x] in data/pipeline.md. ' +
    MERGE_STEP +
    'Survivors land in the Database with an eligibility status and a Match · Ease pair (Blocked rows show their ' +
    'reason instead); discards stay auditable in Filtered Out.'
  )
}

/**
 * "Generate top 5 reports": gate + score everything, then write the full
 * T1-depth report for only the 5 highest-scoring survivors — the user chose
 * few deep reports over many shallow ones.
 */
export function top5ReportsPrompt(today: string = todayISO()): string {
  return (
    preamble(runBatchId('pipeline-top5'), today) +
    'Work through the whole pending inbox in data/pipeline.md: ' +
    TITLE_PASS +
    UNREADABLE +
    MANY_LISTINGS +
    `(1) apply the user/portals.yml title filters and ${DUPLICATES}; ` +
    '(2) ' + RELEVANCE_GATE +
    '(3) evaluate each SURVIVING listing through the system-prompt pipeline, but DEFER the bundle’s “' + BUNDLE_STEPS.report + '” step (never the score computation): ' +
    'write the score-history + report-summaries rows and the scouting TSV for ALL survivors first. ' +
    '(4) Identify the 5 highest-Priority survivors (Priority = sqrt(Match × Ease); never a Blocked listing); ' +
    'for those 5 ONLY, write the per-listing report ' +
    'under reports/tier-{N}/{Company} - {Role}.md at FULL T1 depth (Role summary + Gaps and opportunities + ' +
    'Comp & demand + Recommendation + Career path impact) regardless of the entry’s actual tier — ' +
    'the user chose 5 deep, defensible reports over many shallow ones. ' +
    'Remaining survivors stay scored with no prose report (report column `—`). ' +
    '(5) Mark all scored URLs [x] in data/pipeline.md. ' +
    MERGE_STEP
  )
}
