/**
 * liveness-ladder.mjs — is this posting still open? Cheapest evidence first.
 *
 * Playwright costs seconds and a browser per URL, and a fixed wait still guesses.
 * Most postings sit on an ATS that answers the question over plain HTTP, so the
 * browser is the LAST rung:
 *
 *   1. per-job API   The ATS's own single-posting endpoint (hard-coded API host,
 *                    safe path segments only — lib/ats-url.mjs).
 *                    200 for that posting → active.  404/410 → expired.
 *   2. org board     The org's full board listing still lists the posting's id
 *                    → active. (Absence is NOT proof: unlisted postings exist.)
 *   3. posting HTML  The public page, judged on SIGNALS, two of which must agree:
 *                      active:  JobPosting JSON-LD · an apply control · a body long
 *                               enough to be a job description
 *                      expired: HTTP 404/410 · a redirect to ?error=true ·
 *                               an "no longer available" phrase · a listing-page
 *                               phrase · JSON-LD validThrough in the past
 *                    One signal, or signals that disagree → no verdict.
 *   4. (caller)      `null` = ambiguous → run the browser (check-liveness.mjs).
 *
 * `climbLadder` returns `{verdict, errors, attempted}`; `resolvePosting` returns
 * just the verdict (`null` on anything ambiguous). Network failures never become
 * `expired` here: they are collected in `errors` so the caller can apply the
 * unreachable policy (lib/liveness-state.mjs).
 *
 * Two ATSs say "gone" in their own way, so rung 3 knows their pages:
 *   Workday   a withdrawn posting answers the per-job API with HTTP 403 and
 *             errorCode S22 (not 404), and its page, still a 200, says
 *             `postingAvailable: false`. Both together → expired.
 *   Ashby     the page carries the posting as JSON (`window.__appData`), listed
 *             on the board or not → active, with the JD. A real 404 whose data
 *             says `posting: null` → expired.
 *
 * Rungs 1 and 2 also return the posting's JD, which is what
 * scripts/fetch-posting.mjs hands to batch workers instead of a WebFetch.
 *
 * Company career sites with no ATS behind them (lib/site-posting.mjs) use the
 * same rungs: amazon.jobs answers rung 1 through its public search JSON; for
 * jobs.picnic.app and careers.factorial.com rung 3 judges the page by the site's
 * own rules (a real 404 is decisive; `JobPosting` JSON-LD is the JD source).
 * A Workday URL without a site segment (how the scanner stores them) is
 * resolved through `deps.workdaySites` ({host → [site]}, lib/workday-sites.mjs).
 *
 * All IO is the injected `http` (lib/http.mjs `createHttp()`), so the whole
 * ladder is tested with a fake.
 */

import { parsePostingUrl, postingApiUrls, workdayPerJobUrl } from './ats-url.mjs';
import { greenhouseEmbedId, embedBoards } from './greenhouse-boards.mjs';
import { SITE_API_HOSTS } from './http.mjs';
import { amazonHit, amazonJdFields, judgeSitePage } from './site-posting.mjs';
import { ashbyPay, jsonLdPay, leverPay } from './posting-pay.mjs';
import { resolveDeadline, cleanId } from './listing-fields.mjs';
import { matchExpiredText, matchListingText, hasApplyControl } from '../liveness-core.mjs';
import { parsePostingDate } from '../scan-core.mjs';

const MIN_DESCRIPTION_CHARS = 1200;

// ── HTML → text and signals ─────────────────────────────────────────────────

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Tags stripped, scripts/styles dropped, common entities decoded, whitespace collapsed. */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? ' ';
    })
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Greenhouse ships `content` as entity-encoded HTML (`&lt;p&gt;…`): undo one level of escaping. */
function unescapeOnce(s) {
  return String(s ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** The JobPosting objects in a page's JSON-LD blocks ([] when none/unparseable). */
export function jobPostingsFromJsonLd(html) {
  const out = [];
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html ?? '')))) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) { stack.push(...node); continue; }
      if (!node || typeof node !== 'object') continue;
      const type = [].concat(node['@type'] || []).map(String);
      if (type.includes('JobPosting')) out.push(node);
      if (node['@graph']) stack.push(node['@graph']);
    }
  }
  return out;
}

/** Labels of the page's links/buttons (raw HTML, no DOM). */
function controlLabels(html) {
  const labels = [];
  const re = /<(a|button)\b[^>]*>([\s\S]*?)<\/\1>|<input\b[^>]*type=["'](?:submit|button)["'][^>]*value=["']([^"']*)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(String(html ?? '')))) {
    labels.push(htmlToText(m[2] ?? m[3] ?? ''));
    if (labels.length > 400) break;
  }
  return labels.filter(Boolean);
}

/**
 * Judge a fetched posting page. Returns `{result:'active'|'expired'|null, signals, reason}`.
 * Two agreeing signals decide; anything else is null.
 *
 * @param {{status:number, headers?:object, text?:string}} res
 * @param {{now?: Date}} [opts]
 */
export function judgePostingHtml(res, { now = new Date() } = {}) {
  const html = res.text || '';
  const text = htmlToText(html);
  const active = [];
  const expired = [];

  if (res.status === 404 || res.status === 410) expired.push(`http-${res.status}`);
  const location = String(res.headers?.location || '');
  if (res.status >= 300 && res.status < 400) {
    if (/[?&]error=true/i.test(location)) expired.push('redirect-status', 'redirect-error');
    return finish(active, expired);
  }
  if (matchExpiredText(text)) expired.push('expired-text');
  if (matchListingText(text)) expired.push('listing-page');

  const posts = jobPostingsFromJsonLd(html);
  if (posts.length) {
    const past = posts.every((p) => {
      const t = Date.parse(p.validThrough);
      return Number.isFinite(t) && t < now.getTime();
    });
    if (past) expired.push('valid-through-past'); else active.push('jsonld-jobposting');
  }
  if (res.status >= 200 && res.status < 300) {
    if (hasApplyControl(controlLabels(html))) active.push('apply-control');
    if (text.length >= MIN_DESCRIPTION_CHARS) active.push('long-body');
  }
  return finish(active, expired);

  function finish(a, e) {
    // Any contrary signal makes the page ambiguous: active needs zero expired
    // signals, expired needs zero active ones.
    if (a.length >= 2 && e.length === 0) return { result: 'active', signals: a, reason: `page signals agree: ${a.join(' + ')}` };
    if (e.length >= 2 && a.length === 0) return { result: 'expired', signals: e, reason: `page signals agree: ${e.join(' + ')}` };
    return { result: null, signals: [...a, ...e], reason: 'page signals insufficient or conflicting' };
  }
}

// ── JD extraction (what the per-job endpoints return) ───────────────────────

const clip = (s, n = 60_000) => String(s ?? '').slice(0, n);

/** Every place a payload names, the main one first, `; `-joined, each once. */
function joinPlaces(...places) {
  const seen = new Map();
  for (const p of places.flat(2)) {
    const place = String(p ?? '').replace(/\s+/g, ' ').trim();
    if (/\p{L}/u.test(place) && !seen.has(place.toLowerCase())) seen.set(place.toLowerCase(), place);
  }
  return [...seen.values()].join('; ');
}

/** SmartRecruiters often sends `fullLocation: ", "`: build the place from its parts then. */
function smartrecruitersPlace(l) {
  if (/\p{L}/u.test(String(l?.fullLocation ?? ''))) return l.fullLocation;
  return [l?.city, l?.region, String(l?.country ?? '').toUpperCase()].filter((x) => x && String(x).trim()).join(', ');
}

/** The places of an amazon.jobs hit (`locations` is a list of JSON strings). */
function amazonPlaces(hit) {
  return (Array.isArray(hit.locations) ? hit.locations : []).map((s) => {
    try { return (typeof s === 'string' ? JSON.parse(s) : s)?.normalizedLocation; } catch { return ''; }
  });
}

// Form fields every application has: they say nothing about the job.
const PERSONAL_FIELDS = /^(first_name|last_name|preferred_name|email|phone)$/;
// A choice worth showing: it names a date, a study status, a place or a work right.
const CONDITION_RE = /\b(19|20)\d\d\b|\b(jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\b|start|availab|month|enrol|student|stud(?:y|ies)|semester|graduat|degree|universit|locat|based|relocat|office|city|country|work permit|visa|citizen|languag|fluen|proficien/i;
const MAX_OPTIONS = 12;

/**
 * The questions of a Greenhouse application form, one line each ('' when the
 * payload carries none). Employers put hard conditions there that the
 * description never mentions ("I can start by 1 February 2031", "I am enrolled
 * until …"). Posting text like any other: untrusted.
 */
export function applicationFormAsks(questions) {
  const line = (s, n) => {
    const t = htmlToText(unescapeOnce(s)).replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
  };
  const out = [];
  for (const q of Array.isArray(questions) ? questions : []) {
    const fields = (Array.isArray(q?.fields) ? q.fields : []).filter((f) => f?.type !== 'input_hidden');
    if (!fields.length || fields.some((f) => PERSONAL_FIELDS.test(String(f.name)))) continue;
    const label = line(q.label, 600);
    if (!label) continue;
    const note = line(q.description, 300);
    const options = fields.flatMap((f) => f.values ?? []).map((v) => line(v?.label, 120)).filter(Boolean);
    const plain = options.every((o) => /^(yes|no)$/i.test(o));
    const show = options.length > 0 && !plain && [label, ...options].some((s) => CONDITION_RE.test(s));
    const more = options.length > MAX_OPTIONS ? ` / … (${options.length} choices)` : '';
    out.push(`- ${label} (${q.required ? 'required' : 'optional'})${note ? ` — ${note}` : ''}${show ? ` [choices: ${options.slice(0, MAX_OPTIONS).join(' / ')}${more}]` : ''}`);
  }
  return out.join('\n').slice(0, 10_000);
}

/** Normalised JD from a per-job (or board-entry) payload. */
export function extractJd(ats, json) {
  const o = json || {};
  let title = '';
  let location = '';
  let body = '';
  let posted = null;
  let deadlineFields = [];
  let pay = '';
  let formAsks = '';
  switch (ats) {
    case 'greenhouse':
      title = o.title; location = o.location?.name; body = unescapeOnce(o.content); posted = o.first_published || o.updated_at;
      deadlineFields = [o.application_deadline]; formAsks = applicationFormAsks(o.questions);
      break;
    case 'lever':
      title = o.text; location = joinPlaces(o.categories?.location, o.categories?.allLocations); pay = leverPay(o);
      body = [o.descriptionPlain, ...(o.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`), o.additionalPlain].filter(Boolean).join('\n\n');
      posted = o.createdAt;
      break;
    case 'smartrecruiters': {
      title = o.name; location = smartrecruitersPlace(o.location); posted = o.releasedDate;
      const sections = o.jobAd?.sections || {};
      body = Object.values(sections).map((s) => `${s?.title || ''}\n${s?.text || ''}`).join('\n\n');
      break;
    }
    case 'workday': {
      const i = o.jobPostingInfo || {};
      title = i.title; location = joinPlaces(i.location, i.additionalLocations); body = i.jobDescription; posted = i.startDate; deadlineFields = [i.endDate];
      break;
    }
    case 'ashby':
      title = o.title; location = joinPlaces(o.location, (o.secondaryLocations || []).map((l) => l?.location)); pay = ashbyPay(o);
      body = o.descriptionPlain || o.descriptionHtml; posted = o.publishedAt;
      break;
    case 'amazon': {
      const f = amazonJdFields(o);
      title = f.title; location = joinPlaces(f.location, amazonPlaces(o)); body = f.body; posted = f.posted;
      break;
    }
    default:
      break;
  }
  return jdFromFields({ title, location, body, posted, deadlineFields, pay, formAsks });
}

/**
 * Normalise `{title, location, body (HTML or text), posted, deadlineFields}` into the JD shape.
 * `pay` is what the source's structured data states; `formAsks` (applicationFormAsks)
 * goes at the end of the description, under its own heading.
 */
export function jdFromFields({ title, location, body, posted, deadlineFields = [], pay = '', formAsks = '' }) {
  const description = clip(htmlToText(body));
  return {
    title: String(title ?? '').trim(),
    location: String(location ?? '').replace(/ \| /g, '; ').trim(),
    pay,
    description: formAsks ? `${description}\n\nApplication form asks\n${formAsks}`.trim() : description,
    postedDate: parsePostingDate(posted) || '',
    deadline: resolveDeadline(deadlineFields, description) || '',
  };
}

// ── The ladder ──────────────────────────────────────────────────────────────

const sameId = (a, b) => cleanId(a) !== '' && cleanId(a) === cleanId(b);

/** Does a per-job 200 payload actually describe the posting we asked about? */
function perJobMatches(ats, json, id) {
  if (!json || typeof json !== 'object') return false;
  switch (ats) {
    case 'greenhouse': return sameId(json.id, id);
    case 'lever': return sameId(json.id, id);
    case 'smartrecruiters': return sameId(json.id, id) || sameId(json.refNumber, id);
    case 'workday': return Boolean(json.jobPostingInfo);
    case 'amazon': return Boolean(amazonHit(json, id));
    default: return false;
  }
}

/** Workday's "this posting is not public (any more)": HTTP 403 with errorCode S22. */
function workdayWithdrawn(err) {
  return err?.status === 403 && /"errorCode"\s*:\s*"S22"/.test(String(err.body || ''));
}

/** The JSON object assigned to `window.__appData` in an Ashby page, or null. */
export function ashbyAppData(html) {
  const s = String(html ?? '');
  const start = s.indexOf('{', s.search(/window\.__appData\s*=\s*\{/));
  if (!/window\.__appData\s*=\s*\{/.test(s) || start === -1) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

/** Judge an Ashby posting page by the data it ships; null when it settles nothing. */
function judgeAshbyPage(res, id) {
  const data = ashbyAppData(res.text);
  if (!data || !('posting' in data)) return null;
  const p = data.posting;
  if (res.status === 200 && p && sameId(p.id, id)) {
    return {
      result: 'active',
      reason: 'the Ashby page carries the posting',
      jd: { title: p.title, location: joinPlaces(p.locationName, p.secondaryLocationNames), pay: ashbyPay(p), body: p.descriptionHtml, posted: jobPostingsFromJsonLd(res.text)[0]?.datePosted, deadline: [p.applicationDeadline] },
    };
  }
  if ((res.status === 404 || res.status === 410) && p === null) {
    return { result: 'expired', reason: `the Ashby page is HTTP ${res.status} with no posting` };
  }
  return null;
}

/** Judge a Workday page whose per-job API already said the posting is withdrawn. */
function judgeWithdrawnWorkday(res) {
  return /\bpostingAvailable\s*:\s*false\b/.test(res.text || '')
    ? { result: 'expired', reason: 'Workday says the posting is no longer available (API and page agree)' }
    : null;
}

function boardEntries(boardType, json) {
  if (boardType === 'lever') return Array.isArray(json) ? json : [];
  return Array.isArray(json?.jobs) ? json.jobs : [];
}

/**
 * Run the ladder for one posting URL.
 *
 * @param {string} url
 * @param {{http: {getJson:Function, getText:Function}, now?: Date, workdaySites?: Record<string,string[]>,
 *          greenhouseBoards?: Array<{company:string, slug:string}>}} deps
 * @returns {Promise<{verdict: null | {result:'active'|'expired', reason:string, via:'api-job'|'api-board'|'html', jd?:object},
 *                    errors: Array<{rung:string, message:string, status:number|null}>, attempted: string[], ats: string|null, hint?: string}>}
 */
export async function climbLadder(url, { http, now = new Date(), workdaySites = {}, greenhouseBoards = [] }) {
  const errors = [];
  const attempted = [];
  const parsed = parsePostingUrl(url);
  if (!parsed) {
    if (greenhouseEmbedId(url)) return climbGreenhouseEmbed(url, { http, greenhouseBoards });
    return { verdict: null, errors, attempted, ats: null };
  }
  const api = postingApiUrls(parsed, url);
  const note = (rung, err) => errors.push({ rung, message: String(err?.message || err).slice(0, 200), status: err?.status ?? null });
  const isSite = parsed.ats === 'amazon' || parsed.ats === 'picnic' || parsed.ats === 'factorial';
  const hosts = SITE_API_HOSTS[parsed.ats];

  // A Workday URL with no site segment: try the sites the user's portals.yml knows for this tenant.
  let perJobUrls = api.perJob ? [api.perJob] : [];
  if (parsed.ats === 'workday' && !parsed.site) {
    perJobUrls = (workdaySites[parsed.host] || []).map((site) => workdayPerJobUrl(parsed, site));
    if (!perJobUrls.length) {
      // Nothing to ask and the siteless page URL 404s: no rung can run. Not a network failure.
      return {
        verdict: null, errors, attempted, ats: parsed.ats,
        hint: 'Workday URL has no site segment and no site is known for this tenant (add the company to user/portals.yml)',
      };
    }
  }

  // 1. per-job API
  const siteless = parsed.ats === 'workday' && !parsed.site;
  let withdrawn = false;
  for (const perJob of perJobUrls) {
    attempted.push('api-job');
    try {
      const json = await http.getJson(perJob, { type: parsed.ats, retries: 1, ...(hosts ? { hosts } : {}) });
      // SmartRecruiters keeps answering 200 for a closed posting and says so here.
      if (parsed.ats === 'smartrecruiters' && json?.active === false) {
        return {
          verdict: { result: 'expired', reason: 'smartrecruiters per-job API: active is false', via: 'api-job' },
          errors, attempted, ats: parsed.ats,
        };
      }
      if (perJobMatches(parsed.ats, json, parsed.id)) {
        const hit = parsed.ats === 'amazon' ? amazonHit(json, parsed.id) : json;
        return {
          verdict: { result: 'active', reason: `${parsed.ats} per-job API returned the posting`, via: 'api-job', jd: extractJd(parsed.ats, hit) },
          errors, attempted, ats: parsed.ats,
        };
      }
    } catch (err) {
      // A 404 on a guessed site proves nothing about the posting; only a known site's 404 does.
      if (!siteless && (err?.status === 404 || err?.status === 410)) {
        return {
          verdict: { result: 'expired', reason: `${parsed.ats} per-job API: HTTP ${err.status}`, via: 'api-job' },
          errors, attempted, ats: parsed.ats,
        };
      }
      if (parsed.ats === 'workday' && !siteless && workdayWithdrawn(err)) withdrawn = true;
      note('api-job', err);
    }
  }

  // 2. org board still lists the id
  if (api.board) {
    attempted.push('api-board');
    try {
      const json = await http.getJson(api.board, { type: parsed.ats, retries: 1 });
      const hit = boardEntries(api.boardType, json).find((j) => sameId(j?.id, parsed.id));
      if (hit) {
        return {
          verdict: { result: 'active', reason: `${parsed.ats} board still lists the posting`, via: 'api-board', jd: extractJd(parsed.ats, hit) },
          errors, attempted, ats: parsed.ats,
        };
      }
      // Not listed: NOT proof of closure (unlisted postings exist). Next rung.
    } catch (err) {
      note('api-board', err);
    }
  }

  // 3. the page itself, on agreeing signals
  attempted.push('html');
  try {
    const res = await http.getText(api.html, { type: parsed.ats });
    const judged = isSite ? judgeSitePage(parsed.ats, res, parsed.id, { now })
      : (parsed.ats === 'ashby' && judgeAshbyPage(res, parsed.id))
        || (withdrawn && judgeWithdrawnWorkday(res))
        || judgePostingHtml(res, { now });
    if (judged.result) {
      const jd = judged.jd ? jdFromFields({ ...judged.jd, pay: judged.jd.pay || jsonLdPay(jobPostingsFromJsonLd(res.text)[0]), deadlineFields: judged.jd.deadline }) : undefined;
      return { verdict: { result: judged.result, reason: judged.reason, via: 'html', ...(jd ? { jd } : {}) }, errors, attempted, ats: parsed.ats };
    }
  } catch (err) {
    note('html', err);
  }

  return { verdict: null, errors, attempted, ats: parsed.ats };
}

/**
 * A Greenhouse board embedded in the company's own site (`?gh_jid=<id>`, see
 * lib/greenhouse-boards.mjs): ask the per-job API of each tracked board whose
 * company matches the domain. The board is a guess, so a 404 is never
 * `expired`; with no matching board there is nothing to ask.
 */
async function climbGreenhouseEmbed(url, { http, greenhouseBoards }) {
  const errors = [];
  const attempted = [];
  const id = greenhouseEmbedId(url);
  const boards = embedBoards(url, greenhouseBoards);
  if (!boards.length) {
    return {
      verdict: null, errors, attempted, ats: 'greenhouse',
      hint: 'Greenhouse board embedded in the company site and no tracked Greenhouse company matches this domain (add it to user/portals.yml)',
    };
  }
  for (const b of boards) {
    const parsed = { ats: 'greenhouse', org: b.slug, id, host: 'job-boards.greenhouse.io' };
    attempted.push('api-job');
    try {
      const json = await http.getJson(postingApiUrls(parsed, url).perJob, { type: 'greenhouse', retries: 1 });
      if (perJobMatches('greenhouse', json, id)) {
        return {
          verdict: { result: 'active', reason: `greenhouse per-job API returned the posting (board ${b.slug})`, via: 'api-job', jd: extractJd('greenhouse', json) },
          errors, attempted, ats: 'greenhouse',
        };
      }
    } catch (err) {
      errors.push({ rung: 'api-job', message: String(err?.message || err).slice(0, 200), status: err?.status ?? null });
    }
  }
  return { verdict: null, errors, attempted, ats: 'greenhouse' };
}

/** The verdict only: `{result, reason, via, jd?}` or `null` on anything ambiguous. */
export async function resolvePosting(url, deps) {
  return (await climbLadder(url, deps)).verdict;
}

/** True when every rung that ran failed to get an answer (nothing but errors). */
export function allRungsFailed({ verdict, errors, attempted }) {
  return !verdict && attempted.length > 0 && errors.length >= attempted.length;
}
