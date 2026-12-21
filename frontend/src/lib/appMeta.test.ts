import { test } from 'node:test'
import assert from 'node:assert/strict'
import { daysBetween, metaFor, referralLabel, timingSummary, type AppMetaEntry } from './appMeta'

const entry = (over: Partial<AppMetaEntry> = {}): AppMetaEntry => ({
  num: 4, company: 'Nimbus Robotics', role: 'Strategy Analyst',
  referral: null, applied_at: null, posting_closed_at: null, outcome_at: null, notes: [],
  ...over,
})

test('metaFor matches by number with a company/role guard', () => {
  const list = [entry(), entry({ num: 5, company: 'Contoso Labs', role: 'Ops Analyst' })]
  assert.equal(metaFor(list, { num: 4, company: 'nimbus robotics', role: 'Strategy Analyst ' })?.num, 4)
  assert.equal(metaFor(list, { num: 4, company: 'Other Co', role: 'Strategy Analyst' }), null)
  assert.equal(metaFor([entry({ company: '', role: '' })], { num: 4, company: 'Any', role: 'Any' })?.num, 4)
  assert.equal(metaFor(list, { num: 9, company: 'Nimbus Robotics', role: 'Strategy Analyst' }), null)
})

test('referralLabel names the referrer, else the network row', () => {
  assert.equal(referralLabel(null), null)
  assert.equal(referralLabel({ by: 'Jordan P.', contact: 3, date: null }), 'Referred by Jordan P.')
  assert.equal(referralLabel({ by: '', contact: 3, date: null }), 'Referred by network #3')
})

test('daysBetween counts whole calendar days', () => {
  assert.equal(daysBetween('2031-03-30', '2031-04-02'), 3)
  assert.equal(daysBetween('2031-04-02', '2031-03-30'), -3)
  assert.equal(daysBetween(null, '2031-04-02'), null)
  assert.equal(daysBetween('soon', '2031-04-02'), null)
})

test('timingSummary reads only the pairs that are known', () => {
  assert.deepEqual(timingSummary(entry()), [])
  assert.deepEqual(
    timingSummary(entry({ referral: { by: 'A', contact: null, date: '2031-03-08' }, posting_closed_at: '2031-03-18', outcome_at: '2031-03-21' })),
    ['Applied 10 days before the posting closed', 'Outcome 3 days after the posting closed', 'Outcome 13 days after applying'],
  )
  assert.deepEqual(
    timingSummary(entry({ applied_at: '2031-03-19', posting_closed_at: '2031-03-18' })),
    ['Applied 1 day after the posting closed'],
  )
  assert.deepEqual(timingSummary(entry({ posting_closed_at: '2031-03-18', outcome_at: '2031-03-18' })), ['Outcome on the day the posting closed'])
})
