import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addListingSpawnId, perListingSpawnId } from './listingSpawn'

const A = { company: 'Contoso', role: 'Analyst', url: 'https://jobs.example/lyon/1' }

test('Tailor and Prep get one id per listing and job', () => {
  const ids = [
    perListingSpawnId('modes/pdf.md', A),
    perListingSpawnId('modes/interview-prep.md', A),
    perListingSpawnId('modes/pdf.md', { ...A, company: 'Nimbus Robotics' }),
    perListingSpawnId('modes/pdf.md', { ...A, url: 'https://jobs.example/porto/2' }),
  ]
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(perListingSpawnId('modes/pdf.md', { ...A, url: `${A.url}/?utm_source=x` }), ids[0])
  assert.equal(perListingSpawnId('modes/pdf.md', { company: 'Contoso', role: 'Analyst', url: '' }), 'popover-modes-pdf-md--contoso--analyst')
})

test('Add & evaluate gets one id per posting', () => {
  assert.notEqual(addListingSpawnId('https://jobs.example/1'), addListingSpawnId('https://jobs.example/2'))
  assert.equal(addListingSpawnId('https://jobs.example/1/?utm_source=x'), addListingSpawnId('https://jobs.example/1'))
})
