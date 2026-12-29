// The wiring end to end, with a stubbed preload: a claude spawn streams its
// result event, exits, and one row lands in batch/logs/app-usage.tsv.

import { test } from 'node:test'
import assert from 'node:assert/strict'

type Cb = (id: string, v: never) => void
const files = new Map<string, string>()
const outputCbs: Cb[] = []
const doneCbs: Cb[] = []
const spawned: string[] = []
const spawnedArgs: string[][] = []
const killed: string[] = []
const ran: string[][] = []

;(globalThis as { window?: unknown }).window = {
  electron: {
    readFile: async (p: string) => files.get(p) ?? null,
    writeFile: async (p: string, c: string) => { files.set(p, c) },
    spawn: async (id: string, _cmd: string, args: string[]) => { spawned.push(id); spawnedArgs.push(args) },
    run: async (_cmd: string, args: string[]) => { ran.push(args); return { code: 0, stdout: '', stderr: '' } },
    kill: async (id: string) => { killed.push(id) },
    onSpawnOutput: (cb: Cb) => { outputCbs.push(cb) },
    onSpawnDone: (cb: Cb) => { doneCbs.push(cb) },
  },
}

const { useSpawnsStore } = await import('@/store/spawns')
const { APP_USAGE_HEADER } = await import('@/lib/usage')

// Main names runs, not ids: events carry the runId of the record's current run.
const runOf = (id: string) => useSpawnsStore.getState().spawns[id].runId
const emitRun = (runId: string, chunk: string) => outputCbs.forEach(cb => cb(runId, chunk as never))
const exitRun = (runId: string, code: number) => doneCbs.forEach(cb => cb(runId, code as never))
const emit = (id: string, chunk: string) => emitRun(runOf(id), chunk)
const exit = (id: string, code: number) => exitRun(runOf(id), code)
const settle = () => new Promise(r => setTimeout(r, 10))

const result = (cost: number) => JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, duration_ms: 61000, num_turns: 12, total_cost_usd: cost,
  usage: { input_tokens: 50, cache_creation_input_tokens: 2000, cache_read_input_tokens: 18000, output_tokens: 900 },
}) + '\n'

test('a finished claude spawn appends one row to app-usage.tsv with the CLI numbers', async () => {
  const st = useSpawnsStore.getState()
  st.start('add-1', 'Add listing: Nimbus Robotics', 'claude', ['--append-system-prompt-file', 'batch/batch-prompt.md', '-p', 'Evaluate'])
  assert.ok(spawned.includes(runOf('add-1')))
  emit('add-1', JSON.stringify({ type: 'system' }) + '\n' + result(0.37).slice(0, 25))   // result split mid-line
  emit('add-1', result(0.37).slice(25))
  exit('add-1', 0)
  await settle()

  const lines = (files.get('batch/logs/app-usage.tsv') ?? '').trim().split('\n')
  assert.equal(lines[0], APP_USAGE_HEADER)
  assert.equal(lines.length, 2)
  const c = lines[1].split('\t')
  assert.equal(c[1], 'add-1')
  assert.deepEqual(c.slice(3, 4).concat(c.slice(6, 14)), ['completed', '50', '2000', '18000', '900', '0.37', '61000', '12', 'app:evaluate'])
  assert.equal(c[14], 'Add listing: Nimbus Robotics')
  assert.equal(useSpawnsStore.getState().spawns['add-1'].usage?.costUsd, 0.37)
})

test('two spawns finishing together both land, and a node spawn or a stopped run adds nothing', async () => {
  const st = useSpawnsStore.getState()
  st.start('a', 'Tailor CV: A', 'claude', ['-p', '/career-ops pdf for A'])
  st.start('b', 'Draft: B', 'claude', ['-p', '/career-ops apply for B'])
  st.start('n', 'Merge', 'node', ['scripts/merge-scouting.mjs'])
  st.start('k', 'Stopped', 'claude', ['-p', 'x'])
  emit('a', result(0.1)); emit('b', result(0.2)); emit('n', 'merged\n'); emit('k', result(0.3))
  st.kill('k')
  exit('a', 0); exit('b', 0); exit('n', 0); exit('k', 143)
  await settle()

  const rows = (files.get('batch/logs/app-usage.tsv') ?? '').trim().split('\n').slice(1).map(l => l.split('\t'))
  assert.deepEqual(rows.map(r => r[1]).sort(), ['a', 'add-1', 'b'])
  assert.equal(rows.find(r => r[1] === 'a')![13], 'app:pdf')
  assert.equal(rows.find(r => r[1] === 'b')![13], 'app:apply')
})

test('a claude spawn that dies before its result event records nothing', async () => {
  const before = files.get('batch/logs/app-usage.tsv')
  useSpawnsStore.getState().start('d', 'Dies', 'claude', ['-p', 'x'])
  emit('d', 'Error: boom\n')
  exit('d', 1)
  await settle()
  assert.equal(files.get('batch/logs/app-usage.tsv'), before)
})

test('finish: a claude run whose call was refused but which finished is done with warnings; one that stopped is an error', async () => {
  const denial = { tool_name: 'Bash', tool_input: { command: 'node scripts/agent-log.mjs list' } }
  const res = (extra: object) => JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, permission_denials: [denial], ...extra,
  }) + '\n'
  const st = useSpawnsStore.getState()
  st.start('rec', 'Full scan', 'claude', ['-p', '/career-ops scan'])
  st.start('blk', 'Full scan', 'claude', ['-p', '/career-ops scan'])
  emit('rec', res({ result: 'Scan done.' }))
  emit('blk', res({ is_error: true }))
  exit('rec', 0); exit('blk', 0)
  await settle()
  const s = useSpawnsStore.getState().spawns
  assert.equal(s.rec.status, 'done')
  assert.deepEqual(s.rec.warnings, ['Bash: node scripts/agent-log.mjs list'])
  assert.equal(s.blk.status, 'error')
  assert.equal(s.blk.warnings, undefined)
  // Only the run that stopped gets the Messages backstop (lib/blockedRunNotice).
  const keys = ran.map(a => a[a.indexOf('--key') + 1])
  assert.deepEqual(keys, [`blocked:${s.blk.startedAt}:blk`])
  // Retrying clears the previous run's outcome.
  await st.retry('rec')
  assert.equal(useSpawnsStore.getState().spawns.rec.warnings, undefined)
})

test('a stopped run that ends late does not touch the run started after it', async () => {
  const st = useSpawnsStore.getState()
  st.start('filter', 'Filter', 'claude', ['-p', 'x'])
  const first = runOf('filter')
  st.kill('filter')
  assert.equal(killed.at(-1), first)
  st.start('filter', 'Filter', 'claude', ['-p', 'x'])
  emitRun(first, 'late words\n'); exitRun(first, 0)
  const rec = useSpawnsStore.getState().spawns.filter
  assert.equal(rec.status, 'running')
  assert.deepEqual(rec.output, [])
  st.kill('filter')
  assert.equal(killed.at(-1), rec.runId)
  exitRun(rec.runId, -1)
  assert.equal(useSpawnsStore.getState().spawns.filter.status, 'killed')
})

test('finish: reported failure, no result, or death by a signal is an error; scripts go by exit code', () => {
  const st = useSpawnsStore.getState()
  const status = (id: string) => useSpawnsStore.getState().spawns[id].status
  const ok = { type: 'result', subtype: 'success', is_error: false }
  for (const id of ['rep', 'none', 'sig', 'tail']) st.start(id, id, 'claude', ['-p', 'x'])
  st.start('script', 'script', 'node', ['x.mjs'])
  emit('rep', JSON.stringify({ ...ok, result: '{"status":"failed","error":"x"}' }) + '\n'); exit('rep', 0)
  exit('none', 0)
  exit('sig', -1)
  emit('tail', JSON.stringify(ok)); exit('tail', 0)   // last line without its newline
  exit('script', 0)
  assert.deepEqual(['rep', 'none', 'sig', 'tail', 'script'].map(status), ['error', 'error', 'error', 'done', 'done'])
  assert.match(useSpawnsStore.getState().spawns.none.output.at(-1)!, /ended before it finished/)
})

test('retry rebuilds the args when it can, and falls back to the old ones', async () => {
  const st = useSpawnsStore.getState()
  let n = 0
  st.start('ev', 'Evaluate', 'claude', ['-p', 'batch-0'], async () => ['-p', `batch-${++n}`])
  exit('ev', 1)
  await st.retry('ev')
  assert.deepEqual(spawnedArgs.at(-1), ['-p', 'batch-1'])
  exit('ev', 1)
  await Promise.all([st.retry('ev'), st.retry('ev')])
  assert.equal(useSpawnsStore.getState().spawns.ev.status, 'running')
  assert.equal(spawned.filter(r => r.startsWith('ev#')).length, 3, 'a double click starts one run')
  st.start('bad', 'Evaluate', 'claude', ['-p', 'old'], () => { throw new Error('no') })
  exit('bad', 1)
  await st.retry('bad')
  assert.deepEqual(spawnedArgs.at(-1), ['-p', 'old'])
})

test('clearing or restarting an id whose run is still going keeps that run visible and stoppable', () => {
  const st = useSpawnsStore.getState()
  st.start('sync', 'Profile sync (1)', 'claude', ['-p', 'one'])
  const first = runOf('sync')
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'one here' }] } }) + '\n'
  emitRun(first, line.slice(0, 20))
  st.clear('sync')
  assert.equal(useSpawnsStore.getState().spawns.sync, undefined)
  st.start('sync', 'Profile sync (2)', 'claude', ['-p', 'two'])
  emitRun(first, line.slice(20))
  const s = useSpawnsStore.getState().spawns
  assert.deepEqual(s.sync.output, [])
  assert.deepEqual(s[first].output, ['one here'])
  st.kill(first)
  assert.equal(killed.at(-1), first)
  exitRun(first, -1)
  assert.equal(useSpawnsStore.getState().spawns[first].status, 'killed')
  assert.equal(useSpawnsStore.getState().spawns.sync.status, 'running')
  exit('sync', 1)
  st.clear('sync')
  assert.equal(useSpawnsStore.getState().spawns.sync, undefined)
})
