/**
 * dream-companies.test.mjs — one dream-company list for the scorer, triage and
 * the reviews: profile.yml › calibration.dream_companies, names or blocks.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calibrationOf, dreamCompanies, isDreamCompany, isRevisitCompany, matchPreference } from './calibration.mjs'
import { triageOptsFromConfig } from './triage-config.mjs'
import { brandLists } from './calibration-advisor.mjs'

const calibration = {
  dream_companies: ['Contoso', { name: 'Nimbus Robotics', functions: ['Analyst'], note: 'why', priority: 'high' }],
  lower_tier_dream_companies: ['Fabrikam'],
}

test('a dream company may be a name or a block, everywhere it counts', () => {
  for (const c of ['contoso', 'Nimbus Robotics']) assert.equal(isDreamCompany(c, calibration), true, c)
  assert.equal(isDreamCompany('Litware', calibration), false)
  assert.equal(isRevisitCompany('Nimbus Robotics', calibration), true)
  assert.equal(matchPreference('Fabrikam', calibration).bonus, 0.25)
  assert.deepEqual(brandLists(calibration).dream, ['Contoso', 'Nimbus Robotics'])
})

test('triage and the scorer read the same list; the old place counts only without it', () => {
  const profile = { calibration, target_roles: { dream_companies: [{ name: 'Litware' }] } }
  assert.deepEqual(triageOptsFromConfig({ profile }).dreamCompanies.map((d) => [d.name, d.priority]),
    [['Contoso', 'top'], ['Nimbus Robotics', 'high'], ['Fabrikam', 'lower']])
  assert.equal(isDreamCompany('Litware', calibrationOf(profile)), false)
  const old = { target_roles: { dream_companies: [{ name: 'Litware' }] }, calibration: { lower_tier_dream_companies: ['Fabrikam'] } }
  assert.deepEqual(dreamCompanies(old).map((d) => d.name), ['Litware'])
  assert.equal(isDreamCompany('Litware', calibrationOf(old)), true)
  assert.deepEqual(calibrationOf(null), {})
})
