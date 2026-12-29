import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionForStatus, listingDecisions, markCovers, parseMarks } from './listing-decisions.mjs';
import { parseScoutingRow } from './scouting-core.mjs';

const app = (num, date, company, role, status, { report = '—', notes = '' } = {}) =>
  `| ${num} | ${date} | ${company} | ${role} | M8.0 E7.0 | ${status} | ❌ | n/d | ${report} | ${notes} |`;
const row = (num, date, company, role, { report = '—', hint = '' } = {}) =>
  parseScoutingRow(`| ${num} | ${date} | ${company} | ${role} | 8 | 7 | T1 | green | ${report} | n/d | ${hint} | |`);
const HISTORY_HEADER = 'date\tcompany\trole\tlocation\turl\tarchetype';
const hist = (...rows) => [HISTORY_HEADER, ...rows.map((r) => r.join('\t'))].join('\n');

test('decisionForStatus groups the canonical states', () => {
  assert.deepEqual(['Applied', 'Interview', 'Rejected', 'Discarded', 'SKIP', 'Evaluated', '**Applied**'].map(decisionForStatus),
    ['sent', 'sent', 'closed', 'closed', 'closed', 'open', 'sent']);
});

test('a scouting row finds its application by promotion link, report file or exact listing', () => {
  const decide = listingDecisions({
    applications: [
      app(8, '2031-03-01', 'Contoso', 'Marketing Intern', 'Applied', { notes: 'Promoted from scouting #40 (T1, green).' }),
      app(9, '2031-03-02', 'Nimbus Robotics', 'Ops Analyst', 'Rejected', { report: '[9](reports/tier-1/Nimbus - Ops.md)' }),
      app(10, '2031-03-03', 'Fabrikam', 'Data Analyst', 'Evaluated'),
    ].join('\n'),
  });
  assert.equal(decide(row(40, '2031-02-20', 'Contoso', 'Marketing Intern (renamed)')).state, 'sent');
  assert.equal(decide(row(55, '2031-02-20', 'Contoso', 'Something else', { hint: 'PROMOTED-8' })).state, 'sent');
  assert.equal(decide(row(41, '2031-02-20', 'Nimbus Robotics', 'Operations', { report: '[41](reports/tier-1/Nimbus - Ops.md)' })).state, 'closed');
  assert.equal(decide(row(42, '2031-02-20', 'Fabrikam', 'Data Analyst')).state, 'open');
  assert.equal(decide(row(43, '2031-02-20', 'Fabrikam', 'Data Engineer')).state, null);
  // Application #9 and scouting row 9 share a number by accident.
  assert.equal(decide(row(9, '2031-02-20', 'Nimbus Robotics', 'Finance Intern')).state, null);
});

test('the same title in another city, or behind another posting, is not decided', () => {
  const decide = listingDecisions({
    applications: app(1, '2031-03-01', 'Contoso', 'Summer Analyst', 'Rejected'),
    history: hist(
      ['2031-03-01', 'Contoso', 'Summer Analyst', 'Lyon, France', 'https://jobs.lever.co/contoso/11111111-1111-1111-1111-111111111111'],
      ['2031-03-05', 'Contoso', 'Summer Analyst', 'Porto, Portugal', 'https://jobs.lever.co/contoso/22222222-2222-2222-2222-222222222222'],
    ),
  });
  assert.equal(decide(row(1, '2031-03-01', 'Contoso', 'Summer Analyst')).state, 'closed');
  assert.equal(decide(row(2, '2031-03-05', 'Contoso', 'Summer Analyst')).state, null);
});

test('marks read with and without the url column', () => {
  assert.deepEqual(parseMarks('company\trole\tdate\nContoso\tAnalyst\t2031-03-01\n'),
    [{ company: 'Contoso', role: 'Analyst', date: '2031-03-01', url: '' }]);
  assert.equal(parseMarks('company\trole\tdate\turl\nContoso\tAnalyst\t2031-03-01\thttps://x.example/1')[0].url, 'https://x.example/1');
});

test('a mark covers its URL and evaluations up to its date, not a later posting', () => {
  const mark = { company: 'Contoso', role: 'Analyst', date: '2031-03-10', url: 'https://x.example/jobs/1' };
  assert.ok(markCovers(mark, { company: 'Contoso', role: 'Analyst', date: '2031-03-10', url: 'https://x.example/jobs/9' }));
  assert.ok(markCovers(mark, { company: 'Contoso', role: 'Analyst', date: '2031-06-01', url: 'https://x.example/jobs/1' }));
  assert.ok(!markCovers(mark, { company: 'Contoso', role: 'Analyst', date: '2031-06-01', url: 'https://x.example/jobs/9' }));
  assert.ok(!markCovers(mark, { company: 'Contoso', role: 'Trader', date: '2031-03-01', url: '' }));
  const decide = listingDecisions({ discarded: 'company\trole\tdate\nContoso\tAnalyst\t2031-03-10' });
  assert.equal(decide(row(3, '2031-03-09', 'Contoso', 'Analyst')).state, 'closed');
  assert.equal(decide(row(4, '2031-04-09', 'Contoso', 'Analyst')).state, null);
});

test('a mark follows the posting: a later re-evaluation of a covered URL stays covered', () => {
  const decide = listingDecisions({
    discarded: 'company\trole\tdate\turl\nContoso\tAnalyst\t2031-03-10\t',
    history: hist(
      ['2031-03-09', 'Contoso', 'Analyst', 'Lyon', 'https://x.example/jobs/1'],
      ['2031-05-01', 'Contoso', 'Analyst', 'Lyon', 'https://x.example/jobs/1'],
      ['2031-05-02', 'Contoso', 'Analyst', 'Lyon', 'https://x.example/jobs/2'],
    ),
  });
  assert.equal(decide(row(1, '2031-05-01', 'Contoso', 'Analyst')).state, 'closed');
  assert.equal(decide(row(2, '2031-05-02', 'Contoso', 'Analyst')).state, null);
});
