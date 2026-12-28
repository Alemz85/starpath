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
import { readTsv, appendTsv, isFresh, todayIso } from './cache-tsv.mjs'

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
  const latest = matches.sort((a, b) => b.last_updated.localeCompare(a.last_updated))[0]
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

/** Append a fresh row. */
export async function append({ country, gross, effective_rate, source, employment_type = 'employee' }) {
  if (!EMPLOYMENT_TYPES.includes(employment_type)) throw new Error(`tax-cache: employment_type must be one of ${EMPLOYMENT_TYPES.join(', ')}`)
  if (!isTaxRate(effective_rate)) throw new Error(`tax-cache: effective_rate must be a decimal from 0 up to 1 (got ${effective_rate})`)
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
