import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addListingMark, indexListingMarks, parseListingMarks, removeListingMark, resolveMarkedListing,
  LISTING_MARKS_HEADER,
} from '@/lib/listingMarks'

const OLD_HEADER = 'company\trole\tdate'
const LYON  = { company: 'Nimbus Robotics', role: 'Data Graduate', date: '2031-03-01', url: 'https://jobs.nimbus.test/1' }
const PORTO = { company: 'Nimbus Robotics', role: 'Data Graduate', date: '2031-03-04', url: 'https://jobs.nimbus.test/2' }

test('parseListingMarks reads old three-column and new four-column rows', () => {
  const marks = parseListingMarks([
    OLD_HEADER,
    'Acme\tML Engineer\t2031-06-01',
    'Globex\tAnalyst\t2031-06-02\thttps://globex.test/1',
    '\t\t',                 // blank → skipped
    'Initech',              // short → skipped
  ].join('\n'))
  assert.deepEqual(marks.map(m => [m.company, m.url]), [['Acme', ''], ['Globex', 'https://globex.test/1']])
  assert.deepEqual(parseListingMarks(null), [])
  assert.deepEqual(parseListingMarks(LISTING_MARKS_HEADER), [])
})

test('a mark does not swallow a later posting with the same title and another URL', () => {
  const history = [LYON, PORTO]
  for (const raw of [
    `${OLD_HEADER}\nNimbus Robotics\tData Graduate\t2031-03-02\n`,
    `${LISTING_MARKS_HEADER}\nNimbus Robotics\tData Graduate\t2031-03-02\t${LYON.url}\n`,
  ]) {
    const marks = indexListingMarks(raw, history)
    assert.equal(marks.covers(LYON), true)
    assert.equal(marks.covers(PORTO), false)
    assert.equal(marks.has('nimbus robotics|data graduate'), false, 'by name: the newest evaluation decides')
  }
})

test('a later re-evaluation of the marked URL stays covered, old rows included', () => {
  const again = { ...LYON, date: '2031-04-10', url: `${LYON.url}/?utm_source=feed` }
  for (const raw of [
    `${OLD_HEADER}\nNimbus Robotics\tData Graduate\t2031-03-02\n`,
    `${LISTING_MARKS_HEADER}\nNimbus Robotics\tData Graduate\t2031-03-02\t${LYON.url}\n`,
  ]) {
    const marks = indexListingMarks(raw, [LYON, PORTO, again])
    assert.equal(marks.covers(again), true)
    assert.equal(marks.covers(PORTO), false)
  }
})

test('a mark covers every evaluation of the title dated on or before it', () => {
  const marks = indexListingMarks(`${OLD_HEADER}\nnimbus robotics\tDATA graduate\t2031-03-04\n`, [LYON, PORTO])
  assert.equal(marks.covers(LYON), true)
  assert.equal(marks.covers(PORTO), true)
})

test('addListingMark writes the url, and upgrades an old header without touching its rows', () => {
  assert.equal(
    addListingMark(null, LYON, '2031-03-02', []),
    `${LISTING_MARKS_HEADER}\nNimbus Robotics\tData Graduate\t2031-03-02\t${LYON.url}\n`,
  )
  assert.equal(
    addListingMark(`${OLD_HEADER}\nGlobex\tAnalyst\t2031-01-01\n`, LYON, '2031-03-02', [LYON]),
    `${LISTING_MARKS_HEADER}\nGlobex\tAnalyst\t2031-01-01\nNimbus Robotics\tData Graduate\t2031-03-02\t${LYON.url}\n`,
  )
})

test('hiding the new posting adds its own mark; a covered one changes nothing', () => {
  const raw = `${OLD_HEADER}\nNimbus Robotics\tData Graduate\t2031-03-02\n`
  assert.equal(addListingMark(raw, LYON, '2031-03-09', [LYON, PORTO]), raw)
  const next = addListingMark(raw, PORTO, '2031-03-09', [LYON, PORTO])
  assert.equal(parseListingMarks(next).length, 2)
  assert.equal(indexListingMarks(next, [LYON, PORTO]).covers(PORTO), true)
})

test('addListingMark keeps tabs and newlines out of the cells', () => {
  const out = addListingMark('', { company: 'Acme\tCo', role: 'Analyst\n(Lyon)' }, '2031-06-01', [])
  assert.equal(out.split('\n')[1], 'Acme Co\tAnalyst (Lyon)\t2031-06-01\t')
})

test('unhiding one posting leaves the mark on the other posting of that title', () => {
  const raw = [
    LISTING_MARKS_HEADER,
    `Nimbus Robotics\tData Graduate\t2031-03-02\t${LYON.url}`,
    `Nimbus Robotics\tData Graduate\t2031-03-09\t${PORTO.url}`,
    'Globex\tData Lead\t2031-01-01\t',
    '',
  ].join('\n')
  const out = removeListingMark(raw, PORTO, [LYON, PORTO])
  const marks = indexListingMarks(out, [LYON, PORTO])
  assert.equal(marks.covers(PORTO), false)
  assert.equal(marks.covers(LYON), true)
  assert.equal(marks.size, 2)
})

test('unhide works on a re-evaluation dated after an old mark', () => {
  const again = { ...LYON, date: '2031-04-10' }
  const raw = `${OLD_HEADER}\nNimbus Robotics\tData Graduate\t2031-03-02\n`
  const out = removeListingMark(raw, again, [LYON, again])
  assert.equal(indexListingMarks(out, [LYON, again]).covers(again), false)
})

test('removeListingMark leaves the file untouched when no mark covers the listing', () => {
  const raw = `${OLD_HEADER}\nGlobex\tData Lead\t2031-06-02\n`
  assert.equal(removeListingMark(raw, LYON, [LYON]), raw)
  assert.equal(removeListingMark(null, LYON, []), '')
})

test('resolveMarkedListing: a bare company + role means its newest evaluation', () => {
  const bare = { company: 'nimbus robotics', role: 'data graduate' }
  assert.equal(resolveMarkedListing(bare, [LYON, PORTO]).url, PORTO.url)
  assert.equal(resolveMarkedListing(LYON, [LYON, PORTO]), LYON)
  assert.equal(resolveMarkedListing({ company: 'Contoso', role: 'x' }, [LYON]).url, undefined)
})
