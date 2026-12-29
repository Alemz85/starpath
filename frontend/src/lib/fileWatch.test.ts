import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { watchFiles } from './fileWatch'

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

test('a burst over several files is one call, a missing file counts once it appears, stop is final', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-watch-'))
  const [a, b] = ['scan-history.tsv', 'hidden.tsv'].map(f => path.join(dir, f))
  fs.writeFileSync(a, 'x\n')
  let calls = 0
  const stop = watchFiles([a, b], () => { calls++ }, { interval: 20, quietMs: 250 })
  await wait(80)
  assert.equal(calls, 0, 'nothing on start')
  for (let i = 0; i < 4; i++) { fs.appendFileSync(a, 'row\n'); await wait(30) }
  fs.writeFileSync(b, 'new\n')
  await wait(800)
  assert.equal(calls, 1)
  stop()
  fs.appendFileSync(a, 'later\n')
  await wait(400)
  assert.equal(calls, 1)
})

test('steady changes still report after the ceiling', async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'file-watch-')), 'scan-history.tsv')
  fs.writeFileSync(f, 'x\n')
  let calls = 0
  const stop = watchFiles([f], () => { calls++ }, { interval: 20, quietMs: 5000, maxMs: 300 })
  await wait(60)
  for (let i = 0; i < 25; i++) { fs.appendFileSync(f, 'row\n'); await wait(30) }
  assert.ok(calls >= 1, 'reported while it was still changing')
  stop()
})
