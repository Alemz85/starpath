import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addToInbox } from './pipelineInbox'

const FILE = '# P\n\n## Pending\n\n- [ ] https://jobs.example/1 | Contoso | Analyst\n- [x] https://jobs.example/2 | Contoso | PM\n'

test('a new URL lands at the top of Pending', () => {
  const r = addToInbox(FILE, 'https://jobs.example/3?q=$1')
  assert.equal(r.outcome, 'added')
  assert.match(r.next, /## Pending\n+- \[ \] https:\/\/jobs\.example\/3\?q=\$1\n/)
  assert.match(addToInbox('', 'https://jobs.example/3').next, /## Pending\n\n- \[ \] https:\/\/jobs\.example\/3\n$/)
  assert.match(addToInbox('# P\n', 'https://jobs.example/3').next, /^# P\n\n## Pending\n\n- \[ \]/)
})

test('a URL that already has a line adds nothing and says which state it is in', () => {
  assert.deepEqual(addToInbox(FILE, 'https://jobs.example/1/?utm_source=x'), { next: FILE, outcome: 'pending' })
  assert.deepEqual(addToInbox(FILE, 'https://jobs.example/2'), { next: FILE, outcome: 'done' })
})
