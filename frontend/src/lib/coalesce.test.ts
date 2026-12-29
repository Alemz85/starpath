import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coalesce } from '@/lib/coalesce'

const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

test('a slow earlier load never lands on a newer one, and a burst costs one extra run', async () => {
  let disk = 'old'
  let shown = ''
  let runs = 0
  const load = coalesce(async () => {
    const read = disk
    await wait(++runs === 1 ? 30 : 1)
    shown = read
  })
  const first = load()
  disk = 'new'
  await Promise.all([load(), load(), load()])
  assert.equal(shown, 'new')
  assert.equal(runs, 2)
  await first
  assert.equal(shown, 'new')
})

test('a failed run rejects for its caller and the next call still runs', async () => {
  let fail = true
  const load = coalesce(async () => { await wait(1); if (fail) throw new Error('no') })
  const a = load()
  const b = load()
  await assert.rejects(a, /no/)
  fail = false
  await b
  await load()
})
