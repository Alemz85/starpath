import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatAge, formatDay } from './utils'

const now = new Date('2026-10-20T12:00:00Z')

test('formatAge: compact spans, no "ago", future dates read "in …"', () => {
  assert.equal(formatAge('2026-10-20T08:00:00Z', now), 'today')
  assert.equal(formatAge('2026-10-17T12:00:00Z', now), '3d')
  assert.equal(formatAge('2026-10-05T12:00:00Z', now), '2w')
  assert.equal(formatAge('2026-07-20T12:00:00Z', now), '3mo')
  assert.equal(formatAge('2025-08-20T12:00:00Z', now), '1y')
  assert.equal(formatAge('2026-10-23T12:00:00Z', now), 'in 3d')
  assert.equal(formatAge('', now), '—')
  assert.equal(formatAge('rolling', now), 'rolling')
})

test('formatDay: day and short month, the year only when it is not this year', () => {
  assert.equal(formatDay('2026-09-14', now), '14 Sep')
  assert.equal(formatDay('2025-09-14', now), '14 Sep 2025')
  assert.equal(formatDay('2026-01-05T23:30:00Z', now), '5 Jan')
  assert.equal(formatDay('', now), '—')
  assert.equal(formatDay('n/d', now), 'n/d')
})
