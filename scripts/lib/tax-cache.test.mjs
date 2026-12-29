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

test('append refuses a rate that falls as pay rises, against fresh rows of the same country and type only', () => {
  const head = 'country\tgross_band_eur\teffective_rate\tsource\tlast_updated\temployment_type'
  const tsv = [head,
    `FR\t30000\t0.2\tcalc A\t${today}\temployee`,
    `FR\t50000\t0.28\tcalc B\t${today}\temployee`,
    `FR\t60000\t0.1\told calc\t2020-01-01\temployee`,
    `FR\t60000\t0\tquoted net\t${today}\temployee`,
    `FR\t35000\t0.05\tcalc C\t${today}\tintern`,
    `PT\t45000\t0.1\tcalc D\t${today}\temployee`,
  ].join('\n') + '\n'
  const { out } = inDir(tsv, `
    const say = async (gross, effective_rate) => t.append({ country: 'FR', gross, effective_rate, source: 'x' }).then(() => 'saved', (e) => e.message)
    console.log(JSON.stringify([await say(40000, 0.3), await say(40000, 0.15), await say(40000, 0.24), await say(50000, 0.29)]))`)
  const [high, low, fits, correction] = JSON.parse(out)
  assert.match(high, /rate 0\.3 at €40000 is above the cached 0\.28 at €50000 \(calc B, .*Not saved\. Check the source again/)
  assert.match(low, /rate 0\.15 at €40000 is below the cached 0\.2 at €30000/)
  assert.equal(fits, 'saved')
  assert.equal(correction, 'saved', 'a row of the same band is being corrected, not contradicted')
})

test('of two rows from one day the later one wins', () => {
  const head = 'country\tgross_band_eur\teffective_rate\tsource\tlast_updated\temployment_type'
  const tsv = [head, `FR\t30000\t0.25\tfirst\t${today}\temployee`, `FR\t30000\t0.21\tcorrected\t${today}\temployee`, `FR\t30000\t0.4\tolder\t2020-01-01\temployee`].join('\n') + '\n'
  const { out } = inDir(tsv, `console.log((await t.lookup('FR', 30000)).source)`)
  assert.equal(out, 'corrected')
})
