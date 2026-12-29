// tax-cache.mjs — Effective-tax-rate cache for the savings-power rubric.
//
// Schema of data/tax-cache.tsv:
//   country  gross_band_eur  effective_rate  source  last_updated  employment_type
//
// gross_band_eur is the gross annual rounded to the nearest €5K. The
// effective_rate is a decimal (e.g. 0.27 for 27%). source names whichever
// calculator the agent used (talent.com, gov.ie, etc.).
//
// employment_type is `intern` or `employee`. An internship stipend is often
// taxed under its own regime (no social contributions, a large deduction), so
// at the same gross it can be half an employee's rate: the two never share a
// row. Lookup returns the freshest row whose country, band AND type match; a
// legacy row with no type (written before the column existed) is never used,
// so the agent re-checks that rate once and caches it with its type.
//
// A file with the older five-column header is rewritten with the new header
// (existing rows keep an empty type) on the next append.

import { readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { resolve } from 'path'
import { readTsv, appendTsv, isFresh, todayIso, latestRow } from './cache-tsv.mjs'

const PATH    = 'data/tax-cache.tsv'
export const HEADERS = ['country', 'gross_band_eur', 'effective_rate', 'source', 'last_updated', 'employment_type']
export const EMPLOYMENT_TYPES = ['intern', 'employee']
const BAND_STEP_EUR = 5000

/** A usable effective rate: a number from 0 (untaxed) up to, not including, 1. */
export function isTaxRate(rate) {
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 && rate < 1
}

/** The rate in a cache cell, or NaN (an empty cell is not 0). */
const cellRate = (cell) => (String(cell ?? '').trim() === '' ? NaN : Number(cell))

/** Round annual gross to the nearest €5K. */
export function roundToBand(gross) {
  return Math.round(gross / BAND_STEP_EUR) * BAND_STEP_EUR
}

/**
 * The tax regime of a listing: `intern` for an internship or a working-student
 * role (`is_intern`, or eligibility_facts.employment), else `employee`.
 */
export function employmentTypeFor({ is_intern, eligibility_facts } = {}) {
  const employment = String(eligibility_facts?.employment ?? '').toLowerCase()
  return is_intern === true || employment === 'internship' || employment === 'working_student' ? 'intern' : 'employee'
}

/**
 * Find a fresh row for (country, gross-rounded-to-5K, employment type).
 * A row whose rate is not usable (`undefined`, 27 for 27%) is ignored.
 * Returns null if nothing within `maxAgeDays`. Tax brackets shift slowly so
 * 90 days is a longer TTL than COL data.
 */
export async function lookup(country, gross, { maxAgeDays = 90, employmentType = 'employee' } = {}) {
  const band = roundToBand(gross)
  const { rows } = await readTsv(PATH)
  const matches = rows.filter(r => r.country === country && Number(r.gross_band_eur) === band
    && (r.employment_type ?? '') === employmentType && isTaxRate(cellRate(r.effective_rate)))
  if (matches.length === 0) return null
  const latest = latestRow(matches)
  if (!isFresh(latest.last_updated, maxAgeDays)) return null
  return {
    country:         latest.country,
    gross_band_eur:  Number(latest.gross_band_eur),
    effective_rate:  Number(latest.effective_rate),
    source:          latest.source,
    last_updated:    latest.last_updated,
    employment_type: latest.employment_type,
  }
}

/** Rewrite a file whose header predates a column, keeping every row (new cells empty). */
async function upgradeHeader() {
  const path = resolve(process.cwd(), PATH)
  if (!existsSync(path)) return
  const { headers, rows } = await readTsv(PATH)
  if (HEADERS.every(h => headers.includes(h))) return
  const lines = [HEADERS.join('\t'), ...rows.map(r => HEADERS.map(h => r[h] ?? '').join('\t'))]
  await writeFile(path, lines.join('\n') + '\n')
}

/**
 * Income tax rises with pay, so a rate below a fresh lower band's, or above a
 * fresh higher band's, for the same country and type means one of the two is
 * wrong. Throws, naming the row it clashes with, so the source gets checked.
 * A rate of 0 (untaxed, or pay quoted net) says nothing about the brackets.
 */
function assertRisesWithPay(rows, { country, band, rate, employmentType, maxAgeDays }) {
  if (rate === 0) return
  const bands = new Map()
  for (const r of rows) {
    if (r.country !== country || (r.employment_type ?? '') !== employmentType || !isTaxRate(cellRate(r.effective_rate))) continue
    const b = Number(r.gross_band_eur)
    if (Number.isFinite(b) && b !== band) bands.set(b, [...(bands.get(b) ?? []), r])
  }
  for (const [b, list] of bands) {
    const row = latestRow(list)
    if (!isFresh(row.last_updated, maxAgeDays)) continue
    const other = cellRate(row.effective_rate)
    if (other === 0) continue
    if (b < band ? rate >= other : rate <= other) continue
    throw new Error(`tax-cache: ${country} ${employmentType} rate ${rate} at €${band} is ${b < band ? 'below' : 'above'} the cached ${other} at €${b} `
      + `(${row.source}, ${row.last_updated}); a ${b < band ? 'higher' : 'lower'} gross cannot be taxed ${b < band ? 'less' : 'more'}. `
      + 'Not saved. Check the source again with a tax calculator for this exact gross; if the cached row is the wrong one, save its corrected rate first. If both sources hold up, run without --write-cache')
  }
}

/** Append a fresh row. Refuses a rate that contradicts a neighbouring fresh band (assertRisesWithPay). */
export async function append({ country, gross, effective_rate, source, employment_type = 'employee' }) {
  if (!EMPLOYMENT_TYPES.includes(employment_type)) throw new Error(`tax-cache: employment_type must be one of ${EMPLOYMENT_TYPES.join(', ')}`)
  if (!isTaxRate(effective_rate)) throw new Error(`tax-cache: effective_rate must be a decimal from 0 up to 1 (got ${effective_rate})`)
  const { rows } = await readTsv(PATH)
  assertRisesWithPay(rows, { country, band: roundToBand(gross), rate: effective_rate, employmentType: employment_type, maxAgeDays: 90 })
  await upgradeHeader()
  await appendTsv(PATH, HEADERS, {
    country,
    gross_band_eur: String(roundToBand(gross)),
    effective_rate: String(effective_rate),
    source,
    last_updated:   todayIso(),
    employment_type,
  })
}
