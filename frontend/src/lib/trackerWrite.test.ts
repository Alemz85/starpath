// The locked applications.md writes, against the repo's real lock, atomic
// write and status log, on a temp folder.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { updateApplicationFieldsLocked, upsertApplicationLocked, type TrackerModules } from './trackerWrite'

const LIB = fileURLToPath(new URL('../../../scripts/lib/', import.meta.url))
const mods = {
  lock: await import(path.join(LIB, 'dir-lock.mjs')),
  atomic: await import(path.join(LIB, 'write-file-atomic.mjs')),
  ledger: await import(path.join(LIB, 'status-ledger.mjs')),
} as unknown as TrackerModules

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Deadline | Report | Notes |\n|---|------|---------|------|-------|--------|-----|----------|--------|-------|\n'
const ROW14 = '| 14 | 2031-01-05 | Contoso | Analyst | M7.1 E6.0 | Evaluated | ❌ | n/d | [#14](reports/tier-2/a.md) | keep |\n'

function tracker(content = `# Applications\n\n${HEADER}${ROW14}`) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-write-'))
  const file = path.join(dir, 'applications.md')
  fs.writeFileSync(file, content)
  return { file, log: path.join(dir, 'status-log.tsv'), read: () => fs.readFileSync(file, 'utf-8') }
}
const NIMBUS = { company: 'Nimbus Robotics', role: 'Strategy Intern', match: 8.1, ease: 7.2, tier: 'T1' }

test('upsert waits for the lock and builds on what the other writer left', async () => {
  const t = tracker()
  let pending: ReturnType<typeof upsertApplicationLocked> | undefined
  await mods.lock.withLock(mods.lock.lockPathFor(t.file), async () => {
    pending = upsertApplicationLocked(t.file, NIMBUS, mods)
    await new Promise(r => setTimeout(r, 60))
    // Another process adds #15 and moves #14 to Applied while the app waits.
    fs.writeFileSync(t.file, t.read().replace('| Evaluated |', '| Applied |')
      + '| 15 | 2031-01-06 | Fabrikam | PM Intern | M6.0 E6.0 | Evaluated | ❌ | n/d | — |  |\n')
  })
  const res = await pending!
  assert.ok(res.ok && res.changed)
  const now = t.read()
  assert.equal(res.ok && res.content, now)
  assert.match(now, /\| 14 \|.*\| Applied \|.*keep/)
  assert.match(now, /\| 15 \|.*Fabrikam/)
  assert.match(now, /\| 16 \|.*Nimbus Robotics \| Strategy Intern \| M8\.1 E7\.2/)
})

test('a new row gets one origin row in the status log; a refresh adds none', async () => {
  const t = tracker()
  const at = () => new Date('2031-01-07T10:00:00Z')
  await upsertApplicationLocked(t.file, NIMBUS, mods, at)
  await upsertApplicationLocked(t.file, { ...NIMBUS, match: 8.4 }, mods, at)
  const rows = fs.readFileSync(t.log, 'utf-8').trim().split('\n').slice(1).map(l => l.split('\t'))
  assert.equal(rows.length, 1)
  const [num, , company, role, from, to, , source] = rows[0]
  assert.deepEqual([num, company, role, from, to, source], ['15', 'Nimbus Robotics', 'Strategy Intern', '', 'Evaluated', 'app'])
  assert.match(t.read(), /M8\.4 E7\.2/)
  const again = await upsertApplicationLocked(t.file, { ...NIMBUS, match: 8.4 }, mods)
  assert.ok(again.ok && !again.changed, 'nothing to write the second time')
})

test('a pipe or newline in the listing cannot split the row', async () => {
  const t = tracker()
  await upsertApplicationLocked(t.file, { ...NIMBUS, role: 'Intern | Lyon\nSummer' }, mods)
  assert.match(t.read(), /\| Nimbus Robotics \| Intern \/ Lyon Summer \| M8\.1/)
})

test('fields: sets deadline and notes, leaves the rest, refuses status and unknown listings', async () => {
  const t = tracker()
  const res = await updateApplicationFieldsLocked(t.file, { company: 'contoso', role: 'Analyst', patch: { deadline: '2031-02-01' } }, mods)
  assert.ok(res.ok && res.changed)
  assert.match(t.read(), /\| 14 \|.*\| Evaluated \| ❌ \| 2031-02-01 \|.*\| keep \|/)
  const before = t.read()
  const status = await updateApplicationFieldsLocked(t.file, { company: 'Contoso', role: 'Analyst', patch: { status: 'Applied' } }, mods)
  assert.equal(!status.ok && status.code, 'EBADARGS')
  const missing = await updateApplicationFieldsLocked(t.file, { company: 'Tailspin', role: 'X', patch: { notes: 'n' } }, mods)
  assert.equal(!missing.ok && missing.code, 'ENOAPP')
  assert.equal(t.read(), before)
})

test('bad arguments and an unreadable tracker come back as errors, not throws', async () => {
  const t = tracker()
  for (const bad of [null, 'x', {}, { company: 'A', role: ' ' }]) {
    const r = await upsertApplicationLocked(t.file, bad, mods)
    assert.equal(!r.ok && r.code, 'EBADARGS')
  }
  const dir = path.join(path.dirname(t.file), 'folder')
  fs.mkdirSync(dir)
  const r = await upsertApplicationLocked(dir, NIMBUS, mods)
  assert.equal(r.ok, false)
})
