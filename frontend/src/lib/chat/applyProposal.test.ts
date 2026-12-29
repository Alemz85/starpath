import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyProposal, type ProposalTracker } from './applyProposal'
import { splitRow, updateApplicationFields, updateApplicationStatus, upsertApplicationRow } from '../applicationsDoc'

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |\n|---|---|---|---|---|---|---|---|---|---|\n'

/** The tracker calls over an in-memory applications.md. */
function fakeTracker(raw: string) {
  const state = { raw, statuses: [] as string[] }
  const save = (next: string) => {
    const changed = next !== state.raw
    state.raw = next
    return Promise.resolve({ ok: true as const, content: next, changed })
  }
  const tracker: ProposalTracker = {
    upsertApplication: args => save(upsertApplicationRow(state.raw, args)),
    updateApplicationFields: ({ company, role, patch }) => save(updateApplicationFields(state.raw, company, role, patch)),
    setStatus: async req => {
      state.statuses.push(req.status)
      state.raw = updateApplicationStatus(state.raw, req.company ?? '', req.role ?? '', req.status)
      return { ok: true, changed: true, to: req.status, date: '2031-01-01', entries: [] }
    },
  }
  return { state, tracker, row: () => splitRow(state.raw.trim().split('\n').at(-1)!) }
}
const TRACKED = `${HEADER}| 1 | 2031-01-05 | Contoso | Analyst | M7.1 E6 | Applied | ✅ | 2031-02-01 | [#1](reports/tier-2/a.md) | Referred by a friend |\n`
const apply = (over: object) => ({ kind: 'apply' as const, company: 'Contoso', role: 'Analyst', ...over })

test('an apply card on a tracked row adds its note and never moves the status back', async () => {
  const t = fakeTracker(TRACKED)
  const line = await applyProposal(apply({ status: 'Evaluated', notes: 'Asked about start | date\nin May' }), t.tracker)
  assert.equal(t.row()[9], 'Referred by a friend; Asked about start / date in May')
  assert.equal(t.row()[5], 'Applied')
  assert.deepEqual(t.state.statuses, [])
  assert.match(line, /status stays Applied/)
  const once = t.state.raw
  await applyProposal(apply({ status: 'Evaluated', notes: 'Asked about start | date\nin May' }), t.tracker)
  assert.equal(t.state.raw, once, 'confirming twice changes nothing')
})

test('an apply card moves a status forward, and writes a new row whole', async () => {
  const t = fakeTracker(TRACKED)
  await applyProposal(apply({ status: 'Responded' }), t.tracker)
  assert.equal(t.row()[5], 'Responded')
  await applyProposal(apply({ company: 'Fabrikam', status: 'Applied', deadline: '2031-03-01', notes: 'n', match: 7.96, ease: 6.96 }), t.tracker)
  assert.deepEqual([t.row()[2], t.row()[4], t.row()[5], t.row()[7], t.row()[9]], ['Fabrikam', 'M7.96 E6.96', 'Applied', '2031-03-01', 'n'])
})

test('a refused write is an error, not an applied card', async () => {
  const t = fakeTracker(TRACKED)
  t.tracker.upsertApplication = async () => ({ ok: false, error: 'the tracker is locked', code: 'ELOCK' })
  await assert.rejects(applyProposal(apply({}), t.tracker), /the tracker is locked/)
})
