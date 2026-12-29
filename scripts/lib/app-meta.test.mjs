// app-meta.test.mjs — the application context sidecar: tolerant parsing,
// stable serialization, number + company/role matching, the patch rules, the
// locked write through a profile link, and the CLI. Fixtures are fictional.
//
// Run: node --test scripts/lib/app-meta.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  META_NAME, entryMatches, findEntry, metaPathFor, parseMeta, planMetaUpdate, readMeta, readMetaResult, serializeMeta,
  updateMeta, updateMetaAsync,
} from './app-meta.mjs'
import { APPLICATIONS_SCAFFOLD } from './profile-core.mjs'
import { lockPathFor, tryAcquire } from './dir-lock.mjs'

const CLI = fileURLToPath(new URL('../app-meta.mjs', import.meta.url))

const ROWS = [
  '| 1 | 2031-06-01 | Nimbus Robotics | Strategy Analyst | M8.5 E7.5 | Applied | ✅ | 2031-07-15 | [1](reports/tier-1/a.md) | sent |',
  '| 2 | 2031-06-03 | Contoso Labs | Ops Analyst | M7.0 E6.0 | Rejected | ❌ | n/d | [2](reports/tier-2/b.md) |  |',
]
const NIMBUS = { num: 1, company: 'Nimbus Robotics', role: 'Strategy Analyst' }
const CONTOSO = { num: 2, company: 'Contoso Labs', role: 'Ops Analyst' }

function makeRoot({ linked = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'starpath-appmeta-'))
  const body = APPLICATIONS_SCAFFOLD + ROWS.join('\n') + '\n'
  mkdirSync(join(root, 'data'), { recursive: true })
  if (linked) {
    mkdirSync(join(root, 'profiles/main/data'), { recursive: true })
    writeFileSync(join(root, 'profiles/main/data/applications.md'), body)
    symlinkSync('../profiles/main/data/applications.md', join(root, 'data/applications.md'))
  } else {
    writeFileSync(join(root, 'data/applications.md'), body)
  }
  return { root, appsFile: join(root, 'data/applications.md') }
}

/* ───── parse / serialize ────────────────────────────────────────── */

test('parseMeta: missing, empty and broken text give no entries', () => {
  assert.deepEqual(parseMeta(null), [])
  assert.deepEqual(parseMeta('   \n'), [])
  assert.deepEqual(parseMeta('applications: [unclosed'), [])
  assert.deepEqual(parseMeta('applications: 3'), [])
})

test('parseMeta: dates stay strings, bad fields are dropped, string notes are accepted', () => {
  const entries = parseMeta([
    'applications:',
    '  - num: 2',
    '    company: Contoso Labs',
    '    role: Ops Analyst',
    '    referral: { by: Jordan P., contact: 3, date: 2031-06-02 }',
    '    applied_at: 2031-06-02',
    '    posting_closed_at: not a date',
    '    notes:',
    '      - date: 2031-06-10',
    '        text: Rejected a week after closing.',
    '      - Plain note',
    '      - text: ""',
    '  - num: zero',
    '  - num: 1',
  ].join('\n'))
  assert.equal(entries.length, 2)
  const [c, n] = entries
  assert.deepEqual(c.referral, { by: 'Jordan P.', contact: 3, date: '2031-06-02' })
  assert.equal(c.applied_at, '2031-06-02')
  assert.equal(c.posting_closed_at, null)
  assert.deepEqual(c.notes, [{ date: '2031-06-10', text: 'Rejected a week after closing.' }, { date: null, text: 'Plain note' }])
  assert.equal(n.num, 1)
  assert.equal(n.referral, null)
})

test('serializeMeta: round-trips, sorts by number, drops empty entries, keeps dates unquoted', () => {
  const entries = [
    { ...CONTOSO, referral: { by: 'Jordan P.', contact: null, date: '2031-06-02' }, applied_at: null, posting_closed_at: '2031-06-05', outcome_at: null, notes: [{ date: '2031-06-10', text: 'Line one: with a colon' }] },
    { ...NIMBUS, referral: null, applied_at: null, posting_closed_at: null, outcome_at: null, notes: [] },
  ]
  const text = serializeMeta(entries)
  assert.match(text, /^# Context per application/)
  assert.match(text, /posting_closed_at: 2031-06-05/)
  assert.doesNotMatch(text, /num: 1\b/)
  assert.deepEqual(parseMeta(text), [entries[0]])
})

/* ───── matching ─────────────────────────────────────────────────── */

test('entryMatches: number first, company and role guard a reused number', () => {
  const e = { num: 1, company: 'Nimbus Robotics', role: 'Strategy Analyst' }
  assert.equal(entryMatches(e, NIMBUS), true)
  assert.equal(entryMatches(e, { ...NIMBUS, company: 'nimbus robotics ' }), true)
  assert.equal(entryMatches(e, { num: 1, company: 'Other Co', role: 'Strategy Analyst' }), false)
  assert.equal(entryMatches({ num: 1, company: '', role: '' }, NIMBUS), true)
  assert.equal(findEntry([e], CONTOSO), null)
})

/* ───── planMetaUpdate ───────────────────────────────────────────── */

test('planMetaUpdate: sets a referral, dates and a note dated today', () => {
  const { entries, entry } = planMetaUpdate([], NIMBUS, {
    referral: { by: '  Jordan   P. ', contact: '3', date: '2031-05-30' },
    applied_at: '2031-05-30',
    addNote: { text: 'Applied late in the cycle.' },
  }, { today: '2031-06-01' })
  assert.equal(entries.length, 1)
  assert.deepEqual(entry.referral, { by: 'Jordan P.', contact: 3, date: '2031-05-30' })
  assert.equal(entry.applied_at, '2031-05-30')
  assert.deepEqual(entry.notes, [{ date: '2031-06-01', text: 'Applied late in the cycle.' }])
  assert.equal(entry.company, 'Nimbus Robotics')
})

test('planMetaUpdate: clearing everything removes the entry; other entries are untouched', () => {
  const start = planMetaUpdate([], CONTOSO, { addNote: 'kept' }, { today: '2031-06-01' }).entries
  const withNimbus = planMetaUpdate(start, NIMBUS, { referral: { by: 'A. B.' } }).entries
  const out = planMetaUpdate(withNimbus, NIMBUS, { referral: null })
  assert.equal(out.entry, null)
  assert.deepEqual(out.entries.map((e) => e.num), [2])
  const removed = planMetaUpdate(out.entries, CONTOSO, { removeNote: 0 })
  assert.deepEqual(removed.entries, [])
})

test('planMetaUpdate: refuses bad input', () => {
  const codes = (patch) => {
    try { planMetaUpdate([], NIMBUS, patch); return null } catch (e) { return e.code }
  }
  assert.equal(codes({ referral: {} }), 'EBADREFERRAL')
  assert.equal(codes({ referral: { by: 'X', contact: 'abc' } }), 'EBADCONTACT')
  assert.equal(codes({ referral: { by: 'X', date: '31/05/2031' } }), 'EBADDATE')
  assert.equal(codes({ outcome_at: '2031-13-45' }), 'EBADDATE')
  assert.equal(codes({ addNote: { text: '   ' } }), 'EBADNOTE')
  assert.equal(codes({ removeNote: 0 }), 'EBADNOTE')
  assert.equal(codes(null), 'EBADPATCH')
})

/* ───── I/O ──────────────────────────────────────────────────────── */

test('updateMeta: writes beside the real applications.md through a profile link', () => {
  const { root, appsFile } = makeRoot({ linked: true })
  const out = updateMeta({ appsFile, target: { num: 2 }, patch: { addNote: { text: 'First note', date: '2031-06-10' } } })
  assert.equal(out.app.company, 'Contoso Labs')
  const real = join(realpathSync(root), 'profiles/main/data', META_NAME)
  assert.equal(metaPathFor(appsFile), real)
  assert.ok(existsSync(real))
  assert.ok(!existsSync(join(root, 'data', META_NAME)))
  assert.ok(lstatSync(appsFile).isSymbolicLink(), 'the profile link stays a link')
  assert.deepEqual(readMeta(appsFile)[0].notes, [{ date: '2031-06-10', text: 'First note' }])
})

test('updateMeta: unknown number and mismatched role are refused', () => {
  const { appsFile } = makeRoot()
  assert.throws(() => updateMeta({ appsFile, target: { num: 9 }, patch: { addNote: 'x' } }), { code: 'ENOAPP' })
  assert.throws(() => updateMeta({ appsFile, target: { num: 1, company: 'Nimbus Robotics', role: 'Other' }, patch: { addNote: 'x' } }), { code: 'EMISMATCH' })
  const byName = updateMeta({ appsFile, target: { company: 'nimbus robotics', role: 'strategy analyst' }, patch: { addNote: 'x' } })
  assert.equal(byName.app.num, 1)
})

test('updateMetaAsync: waits for the tracker lock instead of writing under it', async () => {
  const { appsFile } = makeRoot()
  const held = tryAcquire(lockPathFor(appsFile), { label: 'test' })
  assert.ok(held)
  const pending = updateMetaAsync({ appsFile, target: { num: 1 }, patch: { addNote: 'after the lock' } })
  await new Promise((r) => setTimeout(r, 150))
  assert.equal(readMeta(appsFile).length, 0)
  held.release()
  const out = await pending
  assert.equal(out.entry.notes[0].text, 'after the lock')
})

/* ───── CLI ──────────────────────────────────────────────────────── */

test('CLI: set-referral, set-dates, add-note, show, remove-note', () => {
  const { root } = makeRoot()
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf-8' })
  assert.equal(run('set-referral', '2', '--by', 'Jordan P.', '--contact', '3', '--date', '2031-06-02').status, 0)
  assert.equal(run('set-dates', '2', '--closed', '2031-06-05', '--outcome', '2031-06-10').status, 0)
  assert.equal(run('add-note', '2', 'Rejected five days after closing.', '--date', '2031-06-10').status, 0)
  const shown = run('show', '2')
  assert.equal(shown.status, 0)
  assert.match(shown.stdout, /Referral: Jordan P\., network #3 \(submitted 2031-06-02\)/)
  assert.match(shown.stdout, /Posting closed: 2031-06-05/)
  assert.match(shown.stdout, /Note 1 \(2031-06-10\): Rejected five days after closing\./)
  const json = JSON.parse(run('show', '2', '--json').stdout)
  assert.equal(json.entry.outcome_at, '2031-06-10')
  assert.equal(run('remove-note', '2', '1').status, 0)
  assert.equal(JSON.parse(run('show', '2', '--json').stdout).entry.notes.length, 0)
  assert.equal(run('set-dates', '2', '--closed', '').status, 0)
  assert.equal(JSON.parse(run('show', '2', '--json').stdout).entry.posting_closed_at, null)
  const bad = run('set-dates', '2', '--outcome', 'soon')
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /YYYY-MM-DD/)
  assert.equal(run('show', '7').status, 2)
  const text = readFileSync(join(root, 'data', META_NAME), 'utf-8')
  assert.match(text, /by: Jordan P\./)
})

/* ───── a file that cannot be read in full is never written over ──── */

test('a YAML typo: updates throw and change nothing, reads report it', async () => {
  const { root, appsFile } = makeRoot()
  updateMeta({ appsFile, target: { num: 2 }, patch: { referral: { by: 'Jordan P.' }, addNote: 'keep me' } })
  const file = metaPathFor(appsFile)
  const good = readFileSync(file, 'utf-8')
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf-8' })
  for (const [broken, why] of [
    [good.replace('by: Jordan P.', 'by: Jordan: referral'), /YAML error on line \d+/],
    [good.replace('applications:', 'aplications:'), /no `applications:` list/],
    [good.replace('num: 2', 'nmu: 2'), /entry 1 has no valid application number/],
  ]) {
    writeFileSync(file, broken)
    const patch = { addNote: 'new' }
    assert.throws(() => updateMeta({ appsFile, target: { num: 1 }, patch }), (e) => e.code === 'EBADMETA' && why.test(e.message))
    await assert.rejects(updateMetaAsync({ appsFile, target: { num: 1 }, patch }), { code: 'EBADMETA' })
    assert.equal(run('add-note', '1', 'new').status, 2)
    assert.equal(readFileSync(file, 'utf-8'), broken, 'nothing written')
    assert.deepEqual(readMeta(appsFile), [], 'the list shape is unchanged')
    assert.match(readMetaResult(appsFile).error, why)
    const list = run('list')
    assert.equal(list.status, 2)
    assert.match(list.stderr, why)
    assert.deepEqual(JSON.parse(run('list', '--json').stdout), [])
  }
  writeFileSync(file, good)
  updateMeta({ appsFile, target: { num: 1 }, patch: { addNote: 'new' } })
  assert.equal(readMeta(appsFile).length, 2)
  assert.equal(readMetaResult(appsFile).error, null)
})
