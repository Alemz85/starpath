// The data store over a stubbed preload: what a load, a Hide, a Discard and an
// Apply do to the files and to what the views see.

import { test } from 'node:test'
import assert from 'node:assert/strict'

const files = new Map<string, string>()
const history = [
  { date: '2031-03-01', company: 'Nimbus Robotics', role: 'Data Graduate', location: 'Lyon', url: 'https://jobs.nimbus.test/1', match: 8, ease: 7 },
  { date: '2031-03-04', company: 'Nimbus Robotics', role: 'Data Graduate', location: 'Porto', url: 'https://jobs.nimbus.test/2', match: 8.1, ease: 7.7 },
]
let applications: object[] = []
let scoutingFails = true
let statusReply: object = { ok: true, changed: true }
const upserts: Record<string, unknown>[] = []

const calls: Record<string, (...a: never[]) => unknown> = {
  readFile: async (p: string) => files.get(p) ?? null,
  writeFile: async (p: string, c: string) => { files.set(p, c) },
  dbScoreHistory: async () => history,
  dbApplications: async () => applications,
  dbScouting: async () => {
    if (scoutingFails) throw new Error("Error invoking remote method 'db:scouting': Error: row 12 is there twice")
    return [{ num: 1, date: '2031-03-04', company: 'Nimbus Robotics', role: 'Data Graduate', match: 8.1, ease: 7.7, tier: 'T1', report: '—', deadline: '2031-04-30', promotion_hint: '', notes: '' }]
  },
  trackerSetStatus: async () => statusReply,
  trackerUpsertApplication: async (args: Record<string, unknown>) => { upserts.push(args); return { ok: true, content: '', changed: true } },
}
;(globalThis as { window?: unknown }).window = {
  electron: new Proxy({}, { get: (_t, k: string) => calls[k] ?? (async () => null) }),
}

const { useDataStore } = await import('@/store/data')
const { useDataRootStore } = await import('@/store/dataRoot')
useDataRootStore.setState({ info: { kind: 'private', root: '/x', source: 'default', repoPath: '/x', demoAvailable: false, privateExists: true, ownDataAvailable: true } as never })
const store = () => useDataStore.getState()

test('a source that fails leaves an error and the rest of the data, not an endless Loading', async () => {
  files.set('data/hidden.tsv', 'company\trole\tdate\nNimbus Robotics\tData Graduate\t2031-03-02\n')
  await store().load()
  assert.equal(store().loaded, true)
  assert.equal(store().loading, false)
  assert.equal(store().scoreHistory.length, 2)
  assert.equal(store().loadError, 'Couldn’t read scouting: row 12 is there twice')
  scoutingFails = false
  await store().refresh()
  assert.equal(store().loadError, null)
  assert.equal(store().scouting.length, 1)
})

test('hide and unhide act on the posting they are given', async () => {
  const [lyon, porto] = store().scoreHistory
  assert.deepEqual([store().hidden.covers(lyon), store().hidden.covers(porto)], [true, false])
  await store().hideListing(porto.company, porto.role, porto)
  assert.equal(store().hidden.covers(porto), true)
  assert.match(files.get('data/hidden.tsv')!, /^company\trole\tdate\turl\n.*\n.*\thttps:\/\/jobs\.nimbus\.test\/2\n$/)
  await store().unhideListing(porto.company, porto.role, porto)
  assert.deepEqual([store().hidden.covers(lyon), store().hidden.covers(porto)], [true, false])
})

test('a load that read the files before a Hide does not bring the listing back', async () => {
  const [, porto] = store().scoreHistory
  const read = calls.dbPipeline
  calls.dbPipeline = async () => { await new Promise(r => setTimeout(r, 20)); return [] }
  const slow = store().refresh()
  await store().hideListing(porto.company, porto.role, porto)
  await slow
  assert.equal(store().hidden.covers(porto), true)
  if (read) calls.dbPipeline = read
  else delete calls.dbPipeline
  await store().unhideListing(porto.company, porto.role, porto)
})

test('a discard whose status move is refused changes nothing and says why', async () => {
  applications = [{ num: 1, date: '2031-03-05', company: 'Nimbus Robotics', role: 'Data Graduate', score_raw: 'M8.1 E7.7', status: 'Applied', pdf: 0, deadline: 'n/d', report: '—', notes: '' }]
  await store().refresh()
  const [, porto] = store().scoreHistory
  statusReply = { ok: false, error: 'the tracker is locked', code: 'ELOCK' }
  assert.equal(await store().discardListing(porto.company, porto.role, porto), 'the tracker is locked')
  assert.equal(files.get('data/discarded.tsv'), undefined)
  assert.equal(store().discarded.covers(porto), false)
  statusReply = { ok: true, changed: true }
  assert.equal(await store().discardListing(porto.company, porto.role, porto), null)
  assert.equal(store().discarded.covers(porto), true)
})

test('Apply goes through the locked upsert, with the scouting deadline', async () => {
  const [, porto] = store().scoreHistory
  await store().promoteToApplication({ company: porto.company, role: porto.role, match: porto.match, ease: porto.ease, tier: 'T1', url: porto.url })
  assert.equal(upserts.at(-1)?.deadline, '2031-04-30')
  assert.equal(files.has('data/applications.md'), false, 'the renderer never writes the tracker itself')
})

test('a broken application-meta.yml is reported, not shown as no notes', async () => {
  const entry = { num: 1, company: 'Nimbus Robotics', role: 'Data Graduate', referral: null, applied_at: null, posting_closed_at: null, outcome_at: null, notes: [{ date: null, text: 'n' }] }
  calls.appMetaRead = async () => ({ entries: [entry], error: null })
  await store().refresh()
  assert.equal(store().loadError, null)
  calls.appMetaRead = async () => ({ entries: [], error: 'application-meta.yml has a YAML error on line 3: bad indentation' })
  await store().refresh()
  assert.equal(store().loadError, 'Couldn’t read referrals and notes: application-meta.yml has a YAML error on line 3: bad indentation')
  assert.equal(store().appMeta.length, 1, 'the last good entries stay')
  calls.appMetaRead = async () => ({ entries: [], error: null })
  await store().refresh()
  assert.equal(store().loadError, null)
  assert.equal(store().appMeta.length, 0)
})
