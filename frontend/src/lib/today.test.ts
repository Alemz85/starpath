import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localToday } from '@/lib/today'

test('localToday is the calendar day on the user\'s clock, just after midnight too', () => {
  const saved = process.env.TZ
  process.env.TZ = 'Europe/Paris'
  try {
    const now = new Date('2031-01-14T23:20:00Z') // 00:20 on the 15th in Paris
    assert.equal(now.toISOString().slice(0, 10), '2031-01-14')
    assert.equal(localToday(now), '2031-01-15')
  } finally {
    if (saved === undefined) delete process.env.TZ
    else process.env.TZ = saved
  }
})
