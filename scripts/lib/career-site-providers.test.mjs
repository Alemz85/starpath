/**
 * career-site-providers.test.mjs — the scanner providers for career sites that
 * are not an ATS (amazon, deel, google-careers, sitemap), against small
 * fixtures of what those sites serve. No network. Postings are invented.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import amazon, { parseAmazon, targetCountries } from '../providers/amazon.mjs';
import deel, { parseDeel } from '../providers/deel.mjs';
import google, { parseGoogle, DEFAULT_LEVELS } from '../providers/google-careers.mjs';
import sitemap, { parseSitemap, applyPageDetail } from '../providers/sitemap.mjs';
import { SITEMAP_SITES, sitemapSiteFor } from './sitemap-sites.mjs';
import { ATS_PAGE_HOSTS } from './http.mjs';
import { makeProviderCtx } from './provider-registry.mjs';
import { canonicalizeUrl } from './merge-staging-core.mjs';

const allow = (...names) => (l) => names.some((n) => l.toLowerCase().includes(n));
const ctxFor = (provider, entry, http, extra = {}) =>
  makeProviderCtx(provider, { http, api: provider.detect(entry), entry, sleep: async () => {}, ...extra });

// ── amazon ──────────────────────────────────────────────────────────────────

const FACETS = { facets: {
  normalized_country_code_facet: [{ USA: 900 }, { IRL: 80 }, { FRA: 40 }, { JPN: 30 }],
  location_facet: [{ 'US, OH, Dublin': 5 }, { 'IE, D, Dublin': 70 }, { 'FR, 69, Lyon': 12 }, { 'JP, Tokyo': 30 }],
} };

test('amazon: countries come from the location list; a shared city name counts for its biggest site only', () => {
  assert.deepEqual(targetCountries(FACETS, allow('dublin', 'lyon')), ['IRL', 'FRA']);
  assert.deepEqual(targetCountries(FACETS, allow('ireland')), ['IRL']);
  assert.deepEqual(targetCountries(FACETS, allow('porto')), []);
});

test('amazon: pages until the stated number of hits, only in the target countries', async () => {
  const urls = [];
  const http = { getJson: async (url) => {
    urls.push(url);
    if (url.includes('facets[]')) return FACETS;
    const n = url.includes('offset=0&') ? 100 : 1;
    return { hits: 101, jobs: Array.from({ length: n }, (_, i) => ({ id_icims: 7000000 + i, title: 'Demo Intern', locations: [] })) };
  } };
  const entry = { name: 'Demo', careers_url: 'https://www.amazon.jobs' };
  const jobs = await amazon.fetch(entry, ctxFor(amazon, entry, http, { locationAllowed: allow('lyon') }));
  assert.equal(jobs.length, 101);
  assert.equal(urls.length, 3);
  assert.ok(urls.slice(1).every((u) => u.includes('normalized_country_code[]=FRA') && !u.includes('USA')));
  assert.equal(amazon.detect({ careers_url: 'https://notamazon.jobs/x' }), null);
});

test('amazon: every location with its country name, the written date, a URL without the slug', () => {
  const [j] = parseAmazon({ jobs: [{ id_icims: '7000001', title: 'Demo Intern', posted_date: 'September 7, 2031', locations: [
    JSON.stringify({ normalizedCityName: 'Lyon', normalizedCountryCode: 'FRA' }), JSON.stringify({ city: 'Porto', countryIso3a: 'PRT' }),
  ] }] }, 'Demo');
  assert.deepEqual([j.location, j.extraLocations, j.postedDate, j.url], ['Lyon, France', ['Porto, Portugal'], '2031-09-07', 'https://www.amazon.jobs/en/jobs/7000001']);
});

test('a career-site posting is one identity whatever its locale and slug', () => {
  const same = (a, b) => assert.equal(canonicalizeUrl(a), canonicalizeUrl(b));
  same('https://www.amazon.jobs/en/jobs/7000001', 'https://amazon.jobs/it/jobs/7000001/demo-intern?cmpid=x');
  same('https://jobs.picnic.app/en/vacancies/JDEMO123/a/b', 'https://jobs.picnic.app/jobs/JDEMO123');
  assert.notEqual(canonicalizeUrl('https://www.amazon.jobs/en/jobs/7000001'), canonicalizeUrl('https://www.amazon.jobs/en/jobs/7000002'));
});

// ── deel ────────────────────────────────────────────────────────────────────

const chunk = (s) => `<script>self.__next_f.push([1,${JSON.stringify(s)}])</script>`;
const DEEL_POSTINGS = JSON.stringify([{ id: 'aaaa-1', jobId: 'bbbb-2', title: 'Analyst [EMEA] "Growth" & Ops', createdAt: '2031-02-03T10:00:00Z',
  job: { jobLocations: [{ location: { name: 'Lyon', country: { name: 'France' } } }, { location: { name: 'Porto', country: { name: 'Portugal' } } }] } }]);

test('deel: postings are read out of the streamed page data, even split over chunks', async () => {
  const data = `{"jobBoard":{},"jobPostings":${DEEL_POSTINGS},"more":[1]}`;
  const html = `<html>${chunk(data.slice(0, 90))}${chunk(data.slice(90))}</html>`;
  const [j, ...rest] = parseDeel(html, 'Contoso', 'contoso');
  assert.equal(rest.length, 0);
  assert.equal(j.title, 'Analyst [EMEA] "Growth" & Ops');
  assert.deepEqual([j.location, j.extraLocations], ['Lyon, France', ['Porto, Portugal']]);
  assert.equal(j.url, 'https://jobs.deel.com/contoso/job-details/aaaa-1/overview');
  const entry = { name: 'Contoso', careers_url: 'https://jobs.deel.com/contoso' };
  const page = (text, status = 200) => ({ getText: async () => ({ status, headers: {}, text }) });
  assert.equal((await deel.fetch(entry, ctxFor(deel, entry, page(html)))).length, 1);
  await assert.rejects(deel.fetch(entry, ctxFor(deel, entry, page('<html></html>'))), /layout changed/, 'an unreadable page is an error, never "0 jobs"');
  await assert.rejects(deel.fetch(entry, ctxFor(deel, entry, page('', 404))), /HTTP 404/);
});

// ── google-careers ──────────────────────────────────────────────────────────

const row = (id, title, places) => { const r = Array(21).fill(null); r[0] = id; r[1] = title; r[9] = places.map((p) => [p]); r[12] = [1950000000, 0]; return r; };
const resultsPage = (rows, total) => `<script>AF_initDataCallback({key: 'ds:1', hash: '2', data:${JSON.stringify([rows, null, total, 20])}, sideChannel: {}});</script>`;

test('google-careers: reads each early-career level to its stated total', async () => {
  assert.deepEqual(parseGoogle(resultsPage([row('11', 'Demo Associate', ['Lyon, France', 'Porto, Portugal'])], 1), 'Demo').jobs[0].extraLocations, ['Porto, Portugal']);
  const seen = [];
  const http = { getText: async (url) => {
    const u = new URL(url);
    const [level, page] = [u.searchParams.get('target_level'), u.searchParams.get('page')];
    seen.push(`${level}:${page}`);
    return { status: 200, headers: {}, text: level === 'EARLY' ? resultsPage([row(`2${page}`, 'Role', ['Lyon, France'])], 2) : resultsPage([row('11', 'Intern', ['Lyon, France'])], 1) };
  } };
  const entry = { name: 'Demo', careers_url: 'https://www.google.com/about/careers/applications/jobs/results' };
  assert.equal((await google.fetch(entry, ctxFor(google, entry, http))).length, 3);
  assert.deepEqual(seen, ['INTERN_AND_APPRENTICE:1', 'EARLY:1', 'EARLY:2']);
  assert.deepEqual(google.detect({ ...entry, google_levels: ['MID', 'x&y=1'] }).levels, ['MID']);
  assert.deepEqual(google.detect(entry).levels, [...DEFAULT_LEVELS]);
  assert.equal(google.detect({ careers_url: 'https://www.google.com/search?q=jobs' }), null);
  const broken = { getText: async () => ({ status: 200, headers: {}, text: '<html></html>' }) };
  await assert.rejects(google.fetch(entry, ctxFor(google, entry, broken)), /layout changed/);
});

// ── sitemap ─────────────────────────────────────────────────────────────────

const xml = (...urls) => `<urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;

test('sitemap: every site row is well formed and its hosts are on the page allowlist', () => {
  for (const s of SITEMAP_SITES) {
    assert.equal(sitemapSiteFor(`https://${s.site}/anything`), s);
    for (const u of s.sitemaps) assert.ok(ATS_PAGE_HOSTS.sitemap.includes(new URL(u).hostname), u);
    assert.equal(s.parse('/'), null);
  }
  assert.equal(sitemapSiteFor('https://careers.example.com'), null);
  assert.equal(sitemapSiteFor(''), null);
});

test('sitemap: title and city from the URL; other pages and other languages are ignored', () => {
  const radancy = sitemapSiteFor('https://careers.ing.com');
  assert.deepEqual(parseSitemap(xml('https://careers.ing.com/en/job/the-hague/internship-data-and-strategy/3121/123', 'https://careers.ing.com/en/category/it/1/2/3'), radancy, 'Demo')
    .map((j) => [j.title, j.location, j.externalId]), [['Internship Data And Strategy', 'The Hague', '123']]);
  const picnic = sitemapSiteFor('https://jobs.picnic.app');
  assert.deepEqual(parseSitemap(xml('https://jobs.picnic.app/de/jobangebot/JDEMO123/x/analyst/lyon/rhone/france', 'https://jobs.picnic.app/en/vacancies/JDEMO123/x/data-analyst/lyon/rhone/france'), picnic, 'Demo')
    .map((j) => [j.title, j.location]), [['Data Analyst', 'Lyon, France']]);
  const moved = sitemapSiteFor('https://factorialhr.com/careers');
  assert.equal(parseSitemap(xml('https://careers.factorialhr.com/job_posting/data-intern-123456'), moved, 'Demo')[0].url, 'https://careers.factorial.com/job_posting/data-intern-123456');
});

test('sitemap: the posting page gives the real title, place and dates', () => {
  const job = { title: 'Lyon Data Intern', location: '', postedDate: null, deadline: null };
  const ld = (o) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', ...o })}</script>`;
  const a = applyPageDetail(job, ld({ title: 'Data &amp; AI Intern', datePosted: '2031-03-01', validThrough: '9999-12-31T00:00:00+01:00',
    jobLocation: [{ address: { addressLocality: 'Lyon', addressCountry: 'FR' } }, { address: { addressLocality: 'Porto', addressCountry: { name: 'Portugal' } } }] }));
  assert.deepEqual([a.title, a.location, a.extraLocations, a.postedDate, a.deadline], ['Data & AI Intern', 'Lyon, France', ['Porto, Portugal'], '2031-03-01', null]);
  const b = applyPageDetail(job, '<meta itemprop="streetAddress" content="Lyon East"><meta itemprop="datePosted" content="Mon Mar 03 00:00:00 UTC 2031"><meta itemprop="validThrough" content="Thu Apr 10 23:00:00 UTC 2031"><span itemprop="title" class="x">Data Intern (R&amp;D)</span>');
  assert.deepEqual([b.title, b.location, b.postedDate, b.deadline], ['Data Intern (R&D)', 'Lyon East', '2031-03-03', '2031-04-10']);
  assert.deepEqual(applyPageDetail(job, '<html></html>'), job);
});

test('sitemap: pages are opened only for cities the user looks at; an empty sitemap is an error', async () => {
  const entry = { name: 'Demo', careers_url: 'https://careers.ing.com' };
  const opened = [];
  const http = { getText: async (url) => { opened.push(url); return { status: 200, headers: {}, text: '<html></html>' }; } };
  const ctx = ctxFor(sitemap, entry, http, { locationAllowed: allow('lyon') });
  const jobs = [{ url: 'https://careers.ing.com/1', title: 'A', location: 'Lyon', postedDate: null, deadline: null }, { url: 'https://careers.ing.com/2', title: 'B', location: 'Tokyo' }];
  assert.deepEqual(await sitemap.enrich(jobs, ctx), jobs);
  assert.deepEqual(opened, ['https://careers.ing.com/1']);
  await assert.rejects(sitemap.fetch(entry, ctx), /no postings in the sitemap/);
});

test('sitemap: a worldwide list that starts titles with the city keeps the wanted cities only', async () => {
  const text = xml(...['Lyon-Data-Analyst-69002/1', 'Porto-Analyst-4000/2', 'Porto-Alegre-Analyst/3', 'Lyonnais-Analyst/4', 'Global-Lyon-Lead/5'].map((s) => `https://careers.ey.com/ey/job/${s}/`));
  const http = { getText: async () => ({ status: 200, headers: {}, text }) };
  const run = async (entry, extra) => (await sitemap.fetch(entry, ctxFor(sitemap, entry, http, extra))).map((j) => `${j.location}: ${j.title}`);
  const entry = { name: 'Demo', careers_url: 'https://careers.ey.com' };
  assert.deepEqual(await run({ ...entry, cities: ['Lyon'] }, { locationAllowed: allow('porto') }), ['Lyon: Data Analyst 69002']);
  assert.deepEqual(await run(entry, { locationAllowed: (l) => l === 'Lyon' }), ['Lyon: Data Analyst 69002']);
  const loose = { getText: async () => ({ status: 200, headers: {}, text: xml(...['Porto-Senior-Analyst-4000/1', 'Den-Haag-Analyst/2'].map((s) => `https://careers.ey.com/ey/job/${s}/`)) }) };
  assert.deepEqual((await sitemap.fetch(entry, ctxFor(sitemap, entry, loose, { locationAllowed: (l) => /porto|den haag/i.test(l) }))).map((j) => `${j.location}: ${j.title}`),
    ['Porto: Senior Analyst 4000', 'Den Haag: Analyst'], 'the word after the city stays in the title');
  assert.deepEqual(await run({ ...entry, cities: ['Nice'] }), [], 'no posting in the wanted cities is not an error');
});
