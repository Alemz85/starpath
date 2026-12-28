// ats-url.test.mjs — the page that really shows a posting, and spotting a
// redirect that left it. Fixtures are fictional.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { landedElsewhere, postingApiUrls, parsePostingUrl, postingPageUrl, postingToken, uuidInPath } from './ats-url.mjs';

const UUID = '0a1b2c3d-1111-4222-8333-444455556666';

test('postingPageUrl: a SmartRecruiters posting is read on jobs., never on careers. (which redirects to the homepage)', () => {
  const old = 'https://careers.smartrecruiters.com/Orchard/744000012345678-buyer';
  assert.equal(postingPageUrl(old), 'https://jobs.smartrecruiters.com/Orchard/744000012345678');
  assert.equal(postingApiUrls(parsePostingUrl(old), old).html, 'https://jobs.smartrecruiters.com/Orchard/744000012345678');
  for (const same of ['https://careers.smartrecruiters.com/Orchard', 'https://jobs.example.com/a/1234567', 'not a url']) {
    assert.equal(postingPageUrl(same), same);
  }
});

test('postingToken: the ATS id, else a UUID, else a long number', () => {
  assert.equal(postingToken('https://jobs.smartrecruiters.com/Orchard/744000012345678-buyer'), '744000012345678');
  assert.equal(postingToken(`https://www.example.com/en-XX/careers/position/analyst-${UUID.toUpperCase()}/`), UUID);
  assert.equal(postingToken('https://www.example.com/jobs/1234567/analyst'), '1234567');
  assert.equal(postingToken('https://www.example.com/jobs/analyst-2027'), '');
  assert.equal(uuidInPath('nope'), '');
});

test('landedElsewhere: a posting URL that ends on the company homepage', () => {
  const asked = 'https://careers.smartrecruiters.com/Orchard/744000012345678';
  assert.equal(landedElsewhere(asked, 'https://careers.smartrecruiters.com/Orchard', '<h1>Careers at Orchard</h1>'), true);
  assert.equal(landedElsewhere(asked, asked), false);
  assert.equal(landedElsewhere(asked, 'https://jobs.smartrecruiters.com/Orchard/744000012345678-buyer'), false, 'a slug was added');
  assert.equal(landedElsewhere(asked, 'https://www.orchard.example/jobs/buyer', '{"@type": "JobPosting"}'), false, 'the page carries a posting');
  assert.equal(landedElsewhere('https://www.example.com/jobs/analyst', 'https://www.example.com/'), false, 'no id to compare: no claim');
});
