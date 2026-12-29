// Real processes: the runner's whole job is how the OS behaves.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSpawnRunner, signalGroup, stopGroup } from './spawnRunner'

const OPTS = { cwd: process.cwd(), env: process.env }

function harness() {
  const out: Array<[string, string]> = []
  const done: Array<[string, number]> = []
  const runner = createSpawnRunner({
    output: (id, c) => { out.push([id, c]) },
    done: (id, code) => { done.push([id, code]) },
  })
  const start = (id: string, script: string) => {
    const run = runner.open(id)
    runner.launch(run, process.execPath, ['-e', script], OPTS)
    return run
  }
  const text = (id: string) => out.filter(o => o[0] === id).map(o => o[1]).join('')
  return { runner, start, out, done, text }
}

async function until(cond: () => boolean, what: string, ms = 5000) {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await new Promise(r => setTimeout(r, 20))
  }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const IDLE = 'setInterval(() => {}, 1000)'
// A worker that starts a script of its own and prints the script's pid.
const PARENT = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}]); console.log(c.pid); ${IDLE}`

test('exit codes pass through; death by a signal is -1 and says so, never 0', async () => {
  const h = harness()
  h.start('ok', 'console.log("hi")')
  h.start('bad', 'process.exit(3)')
  h.start('killed', 'process.kill(process.pid, "SIGKILL")')
  await until(() => h.done.length === 3, 'three runs end')
  assert.deepEqual(Object.fromEntries(h.done), { ok: 0, bad: 3, killed: -1 })
  assert.equal(h.text('ok'), 'hi\n')
  assert.match(h.text('killed'), /killed \(SIGKILL\)/)
})

test('a missing command ends the run once, with the reason', async () => {
  const h = harness()
  h.runner.launch(h.runner.open('x'), 'no-such-command-here', [], OPTS)
  await until(() => h.done.length > 0, 'the run ends')
  await new Promise(r => setTimeout(r, 50))
  assert.deepEqual(h.done, [['x', -1]])
  assert.match(h.text('x'), /ENOENT/)
})

test('stop reaches the scripts a worker started', async () => {
  const h = harness()
  h.start('w', PARENT)
  await until(() => /\d+\n/.test(h.text('w')), 'the child pid')
  const child = Number(h.text('w').trim())
  assert.ok(alive(child))
  h.runner.stop('w')
  await until(() => !alive(child) && h.done.length === 1, 'worker and child are gone')
  assert.deepEqual(h.done, [['w', -1]])
})

test('a process that ignores SIGTERM is killed after the grace time', async () => {
  const h = harness()
  const run = h.start('stubborn', `process.on('SIGTERM', () => {}); console.log('up'); ${IDLE}`)
  await until(() => h.text('stubborn') !== '', 'it is up')
  await stopGroup(run.proc!.pid!, 200)
  await until(() => h.done.length === 1, 'it is gone')
  assert.equal(signalGroup(run.proc!.pid!, 0), false)
})

test('a replaced run is stopped and its late output and exit are ignored', async () => {
  const h = harness()
  const old = h.start('same', `process.on('SIGTERM', () => { console.log('late'); process.exit(0) }); console.log('old'); ${IDLE}`)
  await until(() => h.text('same') === 'old\n', 'the first is up')
  h.start('same', `console.log('new'); setTimeout(() => process.exit(7), 400)`)
  await until(() => old.ended, 'the first is gone')
  assert.deepEqual(h.done, [], 'its exit does not end the new run')
  await until(() => h.done.length === 1, 'the second ends')
  assert.deepEqual(h.done, [['same', 7]])
  assert.equal(h.text('same'), 'old\nnew\n')
})

test('a stop while the run is still being prepared keeps it from starting', () => {
  const h = harness()
  const run = h.runner.open('p')
  h.runner.stop('p')
  h.runner.launch(run, process.execPath, ['-e', IDLE], OPTS)
  assert.equal(run.proc, undefined)
  assert.deepEqual(h.done, [['p', -1]])
})

test('stopAll waits until every worker is gone', async () => {
  const h = harness()
  const runs = ['a', 'b'].map(id => h.start(id, `console.log(1); ${IDLE}`))
  await until(() => h.out.length === 2, 'both up')
  await h.runner.stopAll(1000)
  for (const r of runs) assert.equal(signalGroup(r.proc!.pid!, 0), false)
})
