import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  findResultEvent,
  extractScore,
  extractVerdict,
  extractEligibility,
  isBlocked,
  parseWorkerLog,
  extractReported,
  isClosedPostingReason,
  isBrowserReadReason,
  reportedOutcome,
  usageTsvRow,
  USAGE_TSV_HEADER,
} from './batch-usage.mjs'

const RESULT_EVENT = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 184223,
  num_turns: 41,
  result: 'Done.\n```json\n{\n  "status": "completed",\n  "match": 8.25,\n  "ease": 5.6,\n  "eligibility": "amber",\n  "verdict": "stretch",\n  "tier": "T2",\n  "score": 6.8\n}\n```',
  total_cost_usd: 0.8123,
  usage: {
    input_tokens: 1200,
    cache_creation_input_tokens: 45000,
    cache_read_input_tokens: 310000,
    output_tokens: 5400,
  },
}

// ─── findResultEvent ─────────────────────────────────────────────────────────

test('finds a clean single-object log', () => {
  const ev = findResultEvent(JSON.stringify(RESULT_EVENT))
  assert.equal(ev.total_cost_usd, 0.8123)
})

test('finds the result event amid stderr noise before and after', () => {
  const log = [
    'npm warn config production Use `--omit=dev` instead.',
    '{"type":"system","subtype":"init"}',
    JSON.stringify(RESULT_EVENT),
    'some trailing stderr line',
  ].join('\n')
  const ev = findResultEvent(log)
  assert.equal(ev.num_turns, 41)
})

test('picks the LAST result-shaped line when several JSON lines exist', () => {
  const earlier = { ...RESULT_EVENT, total_cost_usd: 0.1 }
  const log = JSON.stringify(earlier) + '\n' + JSON.stringify(RESULT_EVENT)
  assert.equal(findResultEvent(log).total_cost_usd, 0.8123)
})

test('accepts a usage-bearing object without type (older CLI)', () => {
  const ev = { usage: { input_tokens: 5 }, total_cost_usd: 0.01 }
  assert.equal(findResultEvent(JSON.stringify(ev)).total_cost_usd, 0.01)
})

test('returns null for empty / non-JSON / JSON-without-usage logs', () => {
  assert.equal(findResultEvent(''), null)
  assert.equal(findResultEvent('plain text failure\nexit 1'), null)
  assert.equal(findResultEvent('{"type":"assistant","message":{}}'), null)
})

// ─── extractScore ────────────────────────────────────────────────────────────

test('extracts score from the decoded result string', () => {
  assert.equal(extractScore('', RESULT_EVENT), 6.8)
})

test('falls back to raw content for legacy text logs', () => {
  const legacy = 'blah blah\n{"status": "completed", "score": 8.5, "id": "3"}\n'
  assert.equal(extractScore(legacy, null), 8.5)
})

test('returns null when no score is present anywhere', () => {
  assert.equal(extractScore('no json here', { result: 'nope' }), null)
})

test('prefers the result-event score over stray matches in raw content', () => {
  const content = '{"score": 2.0} earlier noise'
  assert.equal(extractScore(content, RESULT_EVENT), 6.8)
})

// ─── blocked listings (score: null) ──────────────────────────────────────────

const BLOCKED_EVENT = {
  ...RESULT_EVENT,
  result: 'Done.\n```json\n{"status": "completed", "match": null, "ease": null, "eligibility": "red", "verdict": "blocked", "tier": "T4", "score": null}\n```',
}

test('a blocked listing has a null score but a blocked verdict', () => {
  assert.equal(extractScore('', BLOCKED_EVENT), null)
  assert.equal(extractVerdict('', BLOCKED_EVENT), 'blocked')
  assert.equal(extractEligibility('', BLOCKED_EVENT), 'red')
  const parsed = parseWorkerLog(JSON.stringify(BLOCKED_EVENT))
  assert.equal(parsed.score, null)
  assert.equal(parsed.verdict, 'blocked')
  assert.equal(parsed.blocked, true)
  assert.equal(parsed.status, 'completed')
})

test('isBlocked: verdict blocked or red eligibility', () => {
  assert.equal(isBlocked('blocked', null), true)
  assert.equal(isBlocked(null, 'red'), true)
  assert.equal(isBlocked('stretch', 'amber'), false)
  assert.equal(isBlocked(null, null), false)
})

test('extractVerdict / extractEligibility: null when absent, case-folded, legacy text logs', () => {
  assert.equal(extractVerdict('no json', { result: 'nope' }), null)
  assert.equal(extractEligibility('no json', { result: 'nope' }), null)
  assert.equal(extractVerdict('{"verdict": "GO"}', null), 'go')
  assert.equal(extractEligibility('{"eligibility": "Green"}', null), 'green')
})

test('an unscored, unblocked log (worker emitted no summary) is not flagged blocked', () => {
  const parsed = parseWorkerLog(JSON.stringify({ ...RESULT_EVENT, result: 'Done, no json.' }))
  assert.equal(parsed.score, null)
  assert.equal(parsed.verdict, null)
  assert.equal(parsed.blocked, false)
})

test('blocked row renders score and verdict cells', () => {
  const row = usageTsvRow({ timestamp: 't', batchId: '1', reportNum: '002', parsed: parseWorkerLog(JSON.stringify(BLOCKED_EVENT)) })
  const cols = row.split('\t')
  assert.equal(cols[4], '-')
  assert.equal(cols[5], 'blocked')
})

// ─── parseWorkerLog ──────────────────────────────────────────────────────────

test('parses a full successful worker log', () => {
  const parsed = parseWorkerLog(JSON.stringify(RESULT_EVENT))
  assert.deepEqual(parsed, {
    status: 'completed',
    score: 6.8,
    verdict: 'stretch',
    blocked: false,
    inputTokens: 1200,
    cacheCreationTokens: 45000,
    cacheReadTokens: 310000,
    outputTokens: 5400,
    costUsd: 0.8123,
    durationMs: 184223,
    numTurns: 41,
    denied: [],
    reported: 'completed',
    reportedError: null,
    outcome: 'completed',
  })
})

test('a worker whose calls were refused is failed, with each refused call named', () => {
  const ev = {
    ...RESULT_EVENT,
    permission_denials: [{ tool_name: 'Write', tool_use_id: 't1', tool_input: { file_path: '/repo/user/cv.md', content: 'x' } }],
  }
  const parsed = parseWorkerLog(JSON.stringify(ev))
  assert.equal(parsed.status, 'failed')
  assert.deepEqual(parsed.denied, ['Write: /repo/user/cv.md'])
})

test('flags is_error results as failed', () => {
  const ev = { ...RESULT_EVENT, is_error: true, result: 'error: something broke' }
  assert.equal(parseWorkerLog(JSON.stringify(ev)).status, 'failed')
})

test('mangled log yields unknown status and null fields, never throws', () => {
  const parsed = parseWorkerLog('claude: command not found')
  assert.equal(parsed.status, 'unknown')
  assert.equal(parsed.inputTokens, null)
  assert.equal(parsed.costUsd, null)
})

// ─── usageTsvRow ─────────────────────────────────────────────────────────────

test('row column count matches the header and nulls render as dashes', () => {
  const parsed = parseWorkerLog('garbage')
  const row = usageTsvRow({ timestamp: '2026-07-01T10:00:00Z', batchId: '12', reportNum: '045', parsed })
  const cols = row.split('\t')
  assert.equal(cols.length, USAGE_TSV_HEADER.split('\t').length)
  assert.equal(cols[0], '2026-07-01T10:00:00Z')
  assert.equal(cols[3], 'unknown')
  assert.equal(cols[5], '-')
})

test('full row renders every numeric field', () => {
  const parsed = parseWorkerLog(JSON.stringify(RESULT_EVENT))
  const row = usageTsvRow({ timestamp: 't', batchId: '1', reportNum: '001', parsed })
  assert.equal(
    row,
    't\t1\t001\tcompleted\t6.8\tstretch\t1200\t45000\t310000\t5400\t0.8123\t184223\t41',
  )
})

// ─── the worker's own verdict on its run ─────────────────────────────────────

const withSummary = (summary) => ({
  ...RESULT_EVENT,
  result: 'Done.\n```json\n' + JSON.stringify(summary, null, 2) + '\n```',
})

test('a worker that exits 0 but reports "status": "failed" is a failed run, with its error', () => {
  const log = JSON.stringify(withSummary({ status: 'failed', id: '7', score: null, error: 'JD unreachable: fetch-posting exit 3, WebFetch empty' }))
  const p = parseWorkerLog(log)
  assert.equal(p.status, 'failed')
  assert.equal(p.outcome, 'failed')
  assert.equal(p.reported, 'failed')
  assert.equal(p.reportedError, 'JD unreachable: fetch-posting exit 3, WebFetch empty')
})

test('a failure whose reason is a closed posting is "closed" (skipped, not retried)', () => {
  const p = parseWorkerLog(JSON.stringify(withSummary({ status: 'failed', error: 'posting closed' })))
  assert.equal(p.outcome, 'closed')
  assert.equal(p.status, 'failed')
  for (const reason of ['Posting is closed', 'role no longer available', 'position has been filled', 'listing expired']) {
    assert.equal(isClosedPostingReason(reason), true, reason)
  }
  for (const reason of ['JD unreachable', 'permission denied: Bash(curl)', null, '']) {
    assert.equal(isClosedPostingReason(reason), false, String(reason))
  }
})

test('a posting parked for a browser read is "parked" (skipped until a person saves it)', () => {
  const p = parseWorkerLog(JSON.stringify(withSummary({ status: 'failed', error: 'needs a browser read' })))
  assert.equal(p.outcome, 'parked')
  assert.equal(p.status, 'failed')
  assert.equal(isBrowserReadReason('Needs a browser read: HTTP 403'), true)
  assert.equal(isBrowserReadReason('JD unreachable'), false)
  assert.equal(reportedOutcome({ status: 'failed', error: 'JD unreachable' }), 'failed')
})

test('skipped_duplicate is its own outcome; a reported completion is "completed"', () => {
  assert.equal(parseWorkerLog(JSON.stringify(withSummary({ status: 'skipped_duplicate', error: null }))).outcome, 'duplicate')
  const ok = parseWorkerLog(JSON.stringify(RESULT_EVENT))
  assert.equal(ok.outcome, 'completed')
  assert.equal(ok.status, 'completed')
  assert.equal(ok.reportedError, null)
})

test('a worker that exits 0 without a reported status is failed, never completed', () => {
  assert.equal(reportedOutcome(null), 'failed')
  assert.equal(reportedOutcome({ status: null, error: null }), 'failed')
  for (const log of ['', 'not json at all', JSON.stringify({ ...RESULT_EVENT, result: 'I will continue with scoring next.' })]) {
    const p = parseWorkerLog(log)
    assert.equal(p.outcome, 'failed', log)
    assert.match(p.reportedError, /^no result/)
  }
  assert.equal(parseWorkerLog(JSON.stringify({ ...RESULT_EVENT, is_error: true })).outcome, 'failed', 'an errored run is not completed')
})

test('a dead Claude login is its own outcome, read only from runs that failed', () => {
  const said = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login`.'
  assert.equal(parseWorkerLog(JSON.stringify({ ...RESULT_EVENT, is_error: true, result: said })).outcome, 'auth')
  assert.equal(parseWorkerLog(`${said}\n`).outcome, 'auth')
  assert.equal(parseWorkerLog('API Error: 401 {"type":"error","error":{"type":"authentication_error"}}').outcome, 'auth')
  // A finished evaluation of a job about logins, and "401(k)", are not auth failures.
  const ok = { ...RESULT_EVENT, result: `They build "failed to authenticate" alerts. ${RESULT_EVENT.result}` }
  assert.equal(parseWorkerLog(JSON.stringify(ok)).outcome, 'completed')
  assert.equal(parseWorkerLog('benefits: 401(k)').outcome, 'failed')
})

test('the LAST status in the result wins, and flag objects with other words are ignored', () => {
  const result = 'Notes {"status": "amber", "reason": "x"}\n{"status": "failed", "error": "first try"}\nretried\n{"status": "completed", "error": null}'
  assert.deepEqual(extractReported(null, { result }), { status: 'completed', error: null })
})

test('an error with escaped quotes decodes; tabs and newlines collapse to one line', () => {
  const result = JSON.stringify({ status: 'failed', error: 'said "no"\tand\nstopped' })
  const r = extractReported(null, { result })
  assert.equal(r.error, 'said "no" and stopped')
})
