import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { FacetFilters } from '@/components/shared/FacetSidebar'
import type { Liveness } from '@/lib/scanHistory'
import { facetChips, reconcileChipOrder, removeFacetChip, splitTrailingToken, tokenChip } from '@/lib/filterChips'

// FacetSidebar.tsx is a React module, so build the empty state here.
const empty = (): FacetFilters => ({
  companies: new Set(), locations: new Set(), archetypes: new Set(), tiers: new Set(),
  verdicts: new Set(), eligibilities: new Set(), employmentTypes: new Set(),
  liveness: new Set<Liveness>(['active']),
  matchMin: 0, matchMax: 10, easeMin: 0, easeMax: 10,
})

test('facetChips: the default state has no chips', () => {
  assert.deepEqual(facetChips(empty()), [])
})

test('facetChips: one chip per selected value, labelled', () => {
  const f = { ...empty(), companies: new Set(['Acme']), verdicts: new Set(['go']), eligibilities: new Set(['amber']), matchMin: 7 }
  assert.deepEqual(facetChips(f).map(c => c.label), ['Eligibility: Check first', 'Verdict: Strong fit', 'Company: Acme', 'Match ≥ 7'])
})

test('facetChips: liveness shows only when it differs from the default', () => {
  const f = { ...empty(), liveness: new Set<Liveness>(['active', 'stale']) }
  assert.deepEqual(facetChips(f).map(c => c.label), ['Liveness: Active', 'Liveness: Stale'])
})

test('facetChips: ranges read as a floor, a ceiling or a span', () => {
  assert.equal(facetChips({ ...empty(), easeMax: 6 })[0].label, 'Ease ≤ 6')
  assert.equal(facetChips({ ...empty(), easeMin: 5.5, easeMax: 8 })[0].label, 'Ease 5.5–8')
})

test('removeFacetChip removes exactly that value', () => {
  const f = { ...empty(), companies: new Set(['Acme', 'Globex']) }
  const next = removeFacetChip(f, 'f:companies:Acme')
  assert.deepEqual([...next.companies], ['Globex'])
  assert.deepEqual([...f.companies], ['Acme', 'Globex'], 'input untouched')
})

test('removeFacetChip resets a range and falls back to active liveness', () => {
  const r = removeFacetChip({ ...empty(), matchMin: 7, matchMax: 9 }, 'f:match')
  assert.equal(r.matchMin, 0); assert.equal(r.matchMax, 10)
  const l = removeFacetChip({ ...empty(), liveness: new Set<Liveness>(['stale']) }, 'f:liveness:stale')
  assert.deepEqual([...l.liveness], ['active'])
})

test('removeFacetChip keeps values that contain colons', () => {
  const f = { ...empty(), archetypes: new Set(['Ops: Strategy']) }
  assert.equal(removeFacetChip(f, 'f:archetypes:Ops: Strategy').archetypes.size, 0)
})

test('tokenChip labels known tokens and refuses the rest', () => {
  assert.deepEqual(tokenChip('company:Acme'), { id: 't:company:Acme', label: 'Company: Acme' })
  assert.equal(tokenChip('company:"Big Co"')?.label, 'Company: Big Co')
  assert.equal(tokenChip('min-match:7')?.label, 'Match ≥ 7')
  assert.equal(tokenChip('colour:red'), null)
  assert.equal(tokenChip('company:'), null)
  assert.equal(tokenChip('acme'), null)
})

test('splitTrailingToken peels a complete token off the end of the text', () => {
  assert.deepEqual(splitTrailingToken('company:Acme'), { token: 'company:Acme', rest: '' })
  assert.deepEqual(splitTrailingToken('analyst tier:T1 '), { token: 'tier:T1', rest: 'analyst' })
  assert.deepEqual(splitTrailingToken('location:"New Town"'), { token: 'location:"New Town"', rest: '' })
  assert.equal(splitTrailingToken('location:"New'), null)
  assert.equal(splitTrailingToken('analyst'), null)
  assert.equal(splitTrailingToken('https://acme.example/jobs'), null)
})

test('reconcileChipOrder keeps application order, appends new, drops gone', () => {
  assert.deepEqual(reconcileChipOrder(['a', 'b', 'c'], ['c', 'a', 'd']), ['a', 'c', 'd'])
  assert.deepEqual(reconcileChipOrder([], ['x', 'y']), ['x', 'y'])
})
