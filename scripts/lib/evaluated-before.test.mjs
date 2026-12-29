// evaluated-before.test.mjs — the duplicate rule. Fixtures are fictional.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findDuplicate, indexEvaluations, postingKey } from './evaluated-before.mjs'

const TODAY = '2031-06-30'
const GH = (id) => `https://job-boards.greenhouse.io/nimbusrobotics/jobs/${id}`
const row = (over = {}) => ({ date: '2031-06-20', company: 'Nimbus Robotics', role: 'Analyst Graduate', location: 'Lyon, France', url: GH(4417001), ...over })
const listing = (over = {}) => ({ url: GH(4417002), company: 'Nimbus Robotics', title: 'Analyst Graduate', locations: ['Lyon, France'], ...over })
const check = (rows, l) => findDuplicate(indexEvaluations(rows), l, TODAY)

test('the same posting is a duplicate for 6 months, whatever its URL looks like', () => {
  const same = listing({ url: `https://boards.greenhouse.io/nimbusrobotics/jobs/4417001?gh_src=x`, locations: ['Porto, Portugal'] })
  assert.equal(check([row({ date: '2031-02-01' })], same), 'same posting')
  assert.equal(check([row({ date: '2030-11-01' })], same), null)
  assert.equal(postingKey('n/d'), '')
})

test('another city of a scored role is evaluated', () => {
  assert.equal(check([row()], listing({ locations: ['Porto, Portugal'] })), null)
  assert.equal(check([row()], listing()), 'same role and city')
  assert.equal(check([row({ location: 'Vienna, Austria; Lyon, France' })], listing()), 'same role and city')
})

test('the same role and city under a new URL is evaluated again after 30 days', () => {
  assert.equal(check([row({ date: '2031-05-31' })], listing()), null)
  assert.equal(check([row({ date: '2031-06-01' })], listing()), 'same role and city')
})

test('an unknown city could be any city; no index means no opinion', () => {
  assert.equal(check([row({ location: 'n/d' })], listing()), 'same role and city')
  assert.equal(check([row()], listing({ locations: [] })), 'same role and city')
  assert.equal(findDuplicate(undefined, listing(), TODAY), null)
})
