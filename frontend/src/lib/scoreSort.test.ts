import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareScoreKeys, scoreSortKey } from '@/lib/scoreSort'

test('scoreSortKey is the mean of Match and Ease', () => {
  assert.equal(scoreSortKey(8, 6), 7)
  assert.ok(Math.abs(scoreSortKey(7.3, 5.1)! - 6.2) < 1e-9)
})

test('scoreSortKey has no key without both scores', () => {
  assert.equal(scoreSortKey(null, 6), null)
  assert.equal(scoreSortKey(8, undefined), null)
  assert.equal(scoreSortKey(Number.NaN, 6), null)
})

test('compareScoreKeys puts a missing key last in both directions', () => {
  const keys = [6, null, 8, 7, null]
  assert.deepEqual([...keys].sort((a, b) => compareScoreKeys(a, b, 'desc')), [8, 7, 6, null, null])
  assert.deepEqual([...keys].sort((a, b) => compareScoreKeys(a, b, 'asc')), [6, 7, 8, null, null])
})

test('the mean ranks a balanced listing above a lopsided one that √(M×E) would tie', () => {
  // 9 · 4 and 6 · 6 both have √(M×E) = 6; the mean gives 6.5 vs 6.
  assert.ok(compareScoreKeys(scoreSortKey(9, 4), scoreSortKey(6, 6)) < 0)
})
