import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addListingMark, parseListingMarks, removeListingMark, LISTING_MARKS_HEADER } from '@/lib/listingMarks'
import { livenessKey } from '@/lib/scanHistory'

test('parseListingMarks collapses a marks log to a key set', () => {
  const tsv = [
    LISTING_MARKS_HEADER,
    'Acme\tML Engineer\t2026-06-01',
    'Globex\tAnalyst\t2026-06-02',
    '\t\t',                 // blank → skipped
    'Initech',              // short → skipped
  ].join('\n')
  const set = parseListingMarks(tsv)
  assert.equal(set.size, 2)
  assert.ok(set.has(livenessKey('Acme', 'ML Engineer')))
  assert.ok(set.has('globex|analyst'))
})

test('parseListingMarks is empty for null/headerless input', () => {
  assert.equal(parseListingMarks(null).size, 0)
  assert.equal(parseListingMarks(LISTING_MARKS_HEADER).size, 0)
})

test('addListingMark creates the file with its header, then appends', () => {
  const first = addListingMark(null, 'Acme', 'Analyst', '2026-06-01')
  assert.equal(first, `${LISTING_MARKS_HEADER}\nAcme\tAnalyst\t2026-06-01\n`)
  const second = addListingMark(first, 'Globex', 'Data Lead', '2026-06-02')
  assert.equal(second, `${LISTING_MARKS_HEADER}\nAcme\tAnalyst\t2026-06-01\nGlobex\tData Lead\t2026-06-02\n`)
})

test('addListingMark is idempotent on the listing key (case and spaces)', () => {
  const raw = `${LISTING_MARKS_HEADER}\nAcme\tAnalyst\t2026-06-01\n`
  assert.equal(addListingMark(raw, ' acme ', 'ANALYST', '2026-07-01'), raw)
})

test('addListingMark keeps tabs and newlines out of the cells', () => {
  const out = addListingMark('', 'Acme\tCo', 'Analyst\n(Lyon)', '2026-06-01')
  assert.equal(out.split('\n')[1], 'Acme Co\tAnalyst (Lyon)\t2026-06-01')
})

test('removeListingMark drops every row of that listing and nothing else', () => {
  const raw = [
    LISTING_MARKS_HEADER,
    'Acme\tAnalyst\t2026-06-01',
    'Globex\tData Lead\t2026-06-02',
    'ACME\tanalyst\t2026-06-03',
    '',
  ].join('\n')
  const out = removeListingMark(raw, 'Acme', 'Analyst')
  assert.equal(out, `${LISTING_MARKS_HEADER}\nGlobex\tData Lead\t2026-06-02\n`)
  assert.equal(parseListingMarks(out).has('acme|analyst'), false)
})

test('removeListingMark leaves the file untouched when the listing is absent', () => {
  const raw = `${LISTING_MARKS_HEADER}\nGlobex\tData Lead\t2026-06-02\n`
  assert.equal(removeListingMark(raw, 'Acme', 'Analyst'), raw)
  assert.equal(removeListingMark(null, 'Acme', 'Analyst'), '')
})
