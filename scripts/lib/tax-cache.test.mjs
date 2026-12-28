// tax-cache.test.mjs — intern and employee rates never share a cache row.
// Each case runs in a throwaway directory (the cache path is relative to the
// working directory). Fixtures are fictional.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { employmentTypeFor } from './tax-cache.mjs'

const MOD = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'tax-cache.mjs')).href
const today = new Date().toISOString().slice(0, 10)

function inDir(setup, code) {
  const dir = mkdtempSync(join(tmpdir(), 'tax-cache-'))
  mkdirSync(join(dir, 'data'))
  if (setup) writeFileSync(join(dir, 'data/tax-cache.tsv'), setup)
  try {
    const r = spawnSync('node', ['--input-type=module', '-e', `const t = await import(${JSON.stringify(MOD)}); ${code}`], { cwd: dir, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return { out: r.stdout.trim(), file: readFileSync(join(dir, 'data/tax-cache.tsv'), 'utf8') }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('employmentTypeFor: internships and working-student roles are intern, the rest employee', () => {
  assert.equal(employmentTypeFor({ is_intern: true }), 'intern')
  assert.equal(employmentTypeFor({ eligibility_facts: { employment: 'working_student' } }), 'intern')
  assert.equal(employmentTypeFor({ eligibility_facts: { employment: 'internship' } }), 'intern')
  assert.equal(employmentTypeFor({ is_intern: false, eligibility_facts: { employment: 'graduate_programme' } }), 'employee')
  assert.equal(employmentTypeFor({}), 'employee')
})

test('lookup matches the employment type; a legacy row with no type is never used', () => {
  const tsv = [
    'country\tgross_band_eur\teffective_rate\tsource\tlast_updated\temployment_type',
    `FR\t20000\t0.13\tintern stipend calc\t${today}\tintern`,
    `FR\t20000\t0.22\temployee calc\t${today}\temployee`,
    `FR\t30000\t0.25\tlegacy calc\t${today}\t`,
  ].join('\n') + '\n'
  const { out } = inDir(tsv, `
    const a = await t.lookup('FR', 21000, { employmentType: 'intern' })
    const b = await t.lookup('FR', 21000, { employmentType: 'employee' })
    const c = await t.lookup('FR', 30000, { employmentType: 'employee' })
    console.log(JSON.stringify([a.effective_rate, b.effective_rate, c]))`)
  assert.deepEqual(JSON.parse(out), [0.13, 0.22, null])
})

test('append upgrades a five-column file to the new header and keeps its rows', () => {
  const legacy = `country\tgross_band_eur\teffective_rate\tsource\tlast_updated\nES\t30000\t0.215\told calc\t${today}\n`
  const { file } = inDir(legacy, `await t.append({ country: 'ES', gross: 31000, effective_rate: 0.08, source: 'stipend calc', employment_type: 'intern' })`)
  const lines = file.trim().split('\n')
  assert.equal(lines[0], 'country\tgross_band_eur\teffective_rate\tsource\tlast_updated\temployment_type')
  assert.equal(lines[1], `ES\t30000\t0.215\told calc\t${today}\t`)
  assert.equal(lines[2], `ES\t30000\t0.08\tstipend calc\t${today}\tintern`)
})

test('a row with an unusable rate is ignored, and append refuses to write one', () => {
  const head = 'country\tgross_band_eur\teffective_rate\tsource\tlast_updated\temployment_type'
  const tsv = [head, ...['undefined', 'NaN', '', '27'].map((r) => `FR\t20000\t${r}\tbad\t${today}\temployee`), `FR\t30000\t0\tquoted net\t${today}\temployee`].join('\n') + '\n'
  const { out, file } = inDir(tsv, `
    const a = await t.lookup('FR', 20000)
    const b = await t.lookup('FR', 30000)
    const refused = []
    for (const r of [undefined, NaN, 27, '0.27', -0.1]) await t.append({ country: 'FR', gross: 20000, effective_rate: r, source: 'x' }).catch(() => refused.push(1))
    console.log(JSON.stringify([a, b.effective_rate, refused.length]))`)
  assert.deepEqual(JSON.parse(out), [null, 0, 5])
  assert.equal(file, tsv, 'nothing written')
})
