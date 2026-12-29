// batch-runner.test.mjs — batch/batch-runner.sh end to end, with a fake
// `claude` on PATH, in a throwaway copy of the scripts. No model is called and
// the listing URLs point at a closed local port. Fixtures are fictional.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sumUsageCost } from './lib/scheduled-run-core.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const U = (n) => `https://127.0.0.1:9/listing/${n}`
const summary = (o) => '```json\n' + JSON.stringify(o) + '\n```'
const event = (result, over = {}) => JSON.stringify({ type: 'result', is_error: false, result, total_cost_usd: 0.5, usage: { input_tokens: 1, output_tokens: 230291 }, ...over })
const DONE = event(summary({ status: 'completed', verdict: 'solid', eligibility: 'green', score: 7.1 }))
const SIGNED_OUT = event('Failed to authenticate: this login cannot be renewed. Run `claude auth login`.', { is_error: true })

/** A temp checkout; `answers[id]` is what the fake claude prints for that batch id ('' = nothing). */
function checkout(answers) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'batch-runner-')))
  cpSync(join(REPO, 'scripts'), join(root, 'scripts'), { recursive: true, filter: (p) => !['jobspy', 'demo', 'node_modules'].includes(basename(p)) && !p.endsWith('.test.mjs') })
  symlinkSync(realpathSync(join(REPO, 'node_modules')), join(root, 'node_modules'))
  for (const d of ['batch', 'modes', 'data', 'user', 'bin', 'answers']) mkdirSync(join(root, d))
  for (const f of ['batch/batch-runner.sh', 'batch/batch-prompt.md', 'modes/_shared.md', 'package.json', 'CLAUDE.md']) cpSync(join(REPO, f), join(root, f))
  cpSync(join(REPO, 'templates'), join(root, 'templates'), { recursive: true })
  writeFileSync(join(root, 'user/cv.md'), '# CV\n')
  writeFileSync(join(root, 'data/pipeline.md'), `# Pipeline\n\n## Pending\n\n${Object.keys(answers).map((id) => `- [ ] ${U(id)} | Nimbus Robotics | Analyst ${id}`).join('\n')}\n`)
  writeFileSync(join(root, 'batch/batch-input.tsv'), 'id\turl\tsource\tnotes\n' + Object.keys(answers).map((id) => `${id}\t${U(id)}\t\tnote-${id}\n`).join(''))
  for (const [id, text] of Object.entries(answers)) writeFileSync(join(root, 'answers', id), text)
  writeFileSync(join(root, 'bin/claude'), `#!/bin/bash
if [[ "$1" == "--help" ]]; then echo 'choices: "dontAsk" --strict-mcp-config --setting-sources --disallowedTools --tools <tools...>'; exit 0; fi
prompt="\${!#}"
id=$(sed -n 's/.*Batch ID: \\([0-9]*\\).*/\\1/p' <<< "$prompt")
echo "$prompt" >> "${root}/calls.log"
cat "${root}/answers/$id"
grep -q '"is_error":true' "${root}/answers/$id" && exit 1
[[ -s "${root}/answers/$id" ]] || exit 1
exit 0
`, { mode: 0o755 })
  return root
}

const run = (root, ...args) => spawnSync('bash', [join(root, 'batch/batch-runner.sh'), ...args], {
  cwd: root, encoding: 'utf-8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, STARPATH_DATA: '' },
})
const state = (root) => Object.fromEntries(readFileSync(join(root, 'batch/batch-state.tsv'), 'utf-8').trim().split('\n').slice(1).map((l) => {
  const [id, , status, , , , score, error, retries] = l.split('\t')
  return [id, { status, score, error, retries }]
}))
const calls = (root) => (existsSync(join(root, 'calls.log')) ? readFileSync(join(root, 'calls.log'), 'utf-8') : '')
const withCheckout = (answers, fn) => {
  const root = checkout(answers)
  try { fn(root) } finally { rmSync(root, { recursive: true, force: true }) }
}

test('only a worker that reports completion is completed; one with no result fails and can be retried', () => {
  withCheckout({ 1: DONE, 2: event('I will continue with scoring next.') }, (root) => {
    const r = run(root)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const s = state(root)
    assert.equal(s[1].status, 'completed')
    assert.deepEqual([s[2].status, s[2].retries], ['failed', '1'])
    assert.match(s[2].error, /no result/)
    // Neither wrote a score row, so neither line is ticked.
    assert.equal(readFileSync(join(root, 'data/pipeline.md'), 'utf-8').match(/- \[ \]/g).length, 2)
  })
})

test('retries are counted for a worker that dies without a word, and an empty source keeps the notes', () => {
  withCheckout({ 1: '', 2: '' }, (root) => {
    run(root)
    assert.match(calls(root), /Notes: note-1/)
    run(root)
    const s = state(root)
    assert.deepEqual([s[1].retries, s[2].retries], ['2', '2'])
    assert.match(s[1].error, /no output/)
    const third = run(root)
    assert.match(third.stdout, /SKIP #1: failed and max retries reached \(raise --max-retries/)
    assert.equal(calls(root).trim().split('\n').length, 4)
  })
})

for (const parallel of ['1', '2']) {
  test(`a signed-out Claude stops the batch and costs no listing a retry (parallel ${parallel})`, () => {
    withCheckout({ 1: SIGNED_OUT, 2: SIGNED_OUT, 3: SIGNED_OUT, 4: SIGNED_OUT }, (root) => {
      for (let i = 0; i < 3; i++) {
        const r = run(root, '--parallel', parallel)
        assert.equal(r.status, 3, r.stdout + r.stderr)
        assert.match(r.stdout, /🔑 Claude login expired/)
      }
      for (const row of Object.values(state(root))) assert.deepEqual([row.status, row.retries], ['pending', '0'])
      assert.ok(calls(root).trim().split('\n').length <= 3 * Number(parallel), 'the rest never started')
      for (const id of [1, 2, 3, 4]) writeFileSync(join(root, 'answers', String(id)), DONE)
      assert.equal(run(root).status, 0)
      assert.ok(Object.values(state(root)).every((row) => row.status === 'completed'))
    })
  })
}

test('a usage ledger with the old 12-column header gets the current one; its rows keep their cost', () => {
  withCheckout({ 1: DONE }, (root) => {
    mkdirSync(join(root, 'batch/logs'))
    const file = join(root, 'batch/logs/usage.tsv')
    writeFileSync(file, [
      'timestamp\tbatch_id\treport_num\tstatus\tscore\tinput_tokens\tcache_creation_tokens\tcache_read_tokens\toutput_tokens\tcost_usd\tduration_ms\tnum_turns',
      '2031-01-01T00:00:00Z\t8\t008\tcompleted\t7\t1\t2\t3\t4\t0.25\t10\t3',
      '2031-01-02T00:00:00Z\t9\t009\tcompleted\t7\tsolid\t1\t2\t3\t4\t0.25\t10\t3',
    ].join('\n') + '\n')
    assert.equal(run(root).status, 0)
    const text = readFileSync(file, 'utf-8')
    assert.ok(text.trim().split('\n').every((l) => l.split('\t').length === 13))
    assert.equal(sumUsageCost(text, 0), 1)
  })
})
