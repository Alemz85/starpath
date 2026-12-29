/**
 * workday — {tenant}.wd{n}.myworkdayjobs.com CXS API (POST search, paginated).
 *
 * The list endpoint carries no absolute date, deadline, posting id or full
 * location list, so `enrich` makes one detail request per job that SURVIVED
 * title/language/dedup (capped per scan); a failed detail request leaves that
 * job as the list described it.
 */
import { resolveDeadline, cleanId } from '../lib/listing-fields.mjs';

const PAGE_LIMIT = 20;
// Big tenants (a 2,000-posting board is 100 requests) answer 429 when paged
// back to back, and one refused page used to throw away every page already
// read. Pace the pages, give a refused page one long pause, and keep what was
// read when it is still refused (no posting is ever expired for being absent).
export const PAGE_DELAY_MS = 250;
export const RATE_LIMIT_PAUSE_MS = 15_000;
// Per scan, per board. A failed detail fetch just leaves the fields empty.
export const DETAIL_LIMIT = 60;
const DETAIL_CONCURRENCY = 5;

/**
 * The page URL of a posting: `{baseUrl}/{site}{externalPath}` (externalPath is
 * `/job/…`). Without a site it falls back to the siteless form older scans
 * stored, which 404s as a page but still identifies the posting.
 */
export function workdayJobUrl(baseUrl, site, externalPath) {
  if (!externalPath) return '';
  if (!baseUrl) return externalPath;
  return `${baseUrl}${site ? `/${site}` : ''}${externalPath}`;
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Where a list item is. Some tenants leave `locationsText` out and print the
 * place as a bullet; it is only trusted when the posting's own path names the
 * same place (`/job/Rosewood-Hill-Street-9/…`), so a "Full time" bullet never
 * reads as a city. `country` is the country a capped board was filtered by.
 */
function listLocation(j, country) {
  if (j.locationsText) return j.locationsText;
  const inPath = slug(/\/job\/([^/]+)\//.exec(j.externalPath || '')?.[1]);
  const place = (j.bulletFields || []).find((b) => inPath && slug(b) === inPath);
  if (!place) return country || '';
  return country ? `${String(place).split(',')[0].trim()}, ${country}` : place;
}

export function parseWorkday(json, companyName, baseUrl, site = '', country = '') {
  const jobs = json?.jobPostings || [];
  return jobs.map((j) => ({
    title: j.title || '',
    url: workdayJobUrl(baseUrl, site, j.externalPath),
    company: companyName,
    location: listLocation(j, country),
    // Workday's list endpoint exposes only a relative "Posted Today / 30+ Days
    // Ago" string — too lossy to trust. The absolute date, deadline and full
    // location list come from the per-posting detail call (enrich).
    postedDate: null,
    deadline: null,
    externalId: '',
    // bulletFields[0] is the requisition id ("R-1042"); the path's trailing
    // `_R-1042` is the fallback.
    requisitionId: cleanId(j.bulletFields?.[0]) || cleanId(/_([A-Za-z0-9-]+)$/.exec(j.externalPath || '')?.[1]),
    _workdayPath: j.externalPath || '',
  }));
}

/**
 * Merge a Workday per-posting detail payload into a job. Pure; the caller does
 * the fetch. `startDate` is the absolute posting date, `endDate` (when a tenant
 * sets it) the application end date; the JD body may also state one.
 */
export function applyWorkdayDetail(job, detail) {
  const info = detail?.jobPostingInfo;
  if (!info) return job;
  // "Assago" alone says nothing to a location list that names countries.
  const country = String(info.country?.descriptor || '').trim();
  const location = info.location && country && !slug(info.location).includes(slug(country))
    ? `${info.location}, ${country}`
    : info.location;
  return {
    ...job,
    postedDate: info.startDate || job.postedDate,
    deadline: resolveDeadline([info.endDate], info.jobDescription) || job.deadline,
    externalId: cleanId(info.jobPostingId || info.id) || job.externalId,
    requisitionId: cleanId(info.jobReqId) || job.requisitionId,
    location: location || job.location,
    extraLocations: Array.isArray(info.additionalLocations) ? info.additionalLocations : job.extraLocations,
  };
}

/**
 * The Workday site (career-site name) a portals.yml entry points at, as
 * `{host, tenant, site}`, or null. Postings scanned before the provider stored
 * the site segment have siteless URLs, which are resolved back through this
 * (liveness ladder, migrate-workday-urls). Reads the explicit CXS `api` URL first, then `careers_url`.
 */
export function workdaySiteOf(entry) {
  const api = String(entry?.api || '').match(/^https:\/\/(([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com)\/wday\/cxs\/([^/]+)\/([^/?#]+)/i);
  if (api) return { host: api[1].toLowerCase(), tenant: api[3], site: api[4] };
  const m = String(entry?.careers_url || '').match(/^https:\/\/(([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com)\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?([^/?#]+)/i);
  if (m && m[3] !== 'job') return { host: m[1].toLowerCase(), tenant: m[2], site: m[3] };
  return null;
}

// Each list page is small (20 postings), but a big tenant answers slowly under
// load; a page that times out is retried and then ends the paging, so give the
// page requests more room than the 10 s default. Capped by lib/http.mjs › LIMITS.
export const BOARD_FEED = Object.freeze({ timeoutMs: 30_000 });

// The list endpoint never serves more than this many postings, whatever the
// board holds, and says `total: 2000` when it is cut off.
export const LIST_CAP = 2000;

/** Every facet group with its values, nested groups (Country / City under one parent) included. */
function facetGroups(facets) {
  return (facets || []).flatMap((f) => {
    const values = f?.values || [];
    const leaves = values.filter((v) => v?.id && v.descriptor && !v.values);
    return [
      ...(f?.facetParameter && leaves.length ? [{ param: f.facetParameter, values: leaves }] : []),
      ...facetGroups(values.filter((v) => v?.values)),
    ];
  });
}

/**
 * The searches that cover a cut-off board's target places: one per allowed
 * country (which also tells us the country of each posting), then one for the
 * allowed cities. [] when the board has no usable location facet.
 */
export function targetSearches(facets, locationAllowed) {
  const groups = facetGroups(facets);
  const pick = (re) => {
    const g = groups.find((x) => re.test(x.param));
    return g ? { param: g.param, values: g.values.filter((v) => locationAllowed(v.descriptor)) } : { values: [] };
  };
  const countries = pick(/country/i);
  const cities = pick(/^locations?$|city/i);
  return [
    ...countries.values.map((v) => ({ appliedFacets: { [countries.param]: [v.id] }, country: v.descriptor })),
    ...(cities.values.length ? [{ appliedFacets: { [cities.param]: cities.values.map((v) => v.id) }, country: '' }] : []),
  ];
}

export default {
  id: 'workday',
  boardFeed: BOARD_FEED,

  detect(entry) {
    if (entry.api && String(entry.api).includes('myworkdayjobs.com')) {
      const baseMatch = String(entry.api).match(/(https:\/\/[^/]+\.myworkdayjobs\.com)/);
      return { url: entry.api, baseUrl: baseMatch ? baseMatch[1] : '', site: workdaySiteOf(entry)?.site || '', explicit: true };
    }
    // https://{tenant}.wd{shard}.myworkdayjobs.com/[{locale}/]{site}
    const t = workdaySiteOf(entry);
    if (!t) return null;
    const baseUrl = `https://${t.host}`;
    return { url: `${baseUrl}/wday/cxs/${t.tenant}/${t.site}/jobs`, baseUrl, site: t.site };
  },

  async fetch(entry, ctx) {
    const first = await this.search(entry, ctx, {});
    if (!first.capped) return first.jobs;
    // A cut-off board: read the places the user looks at instead of whatever
    // 2,000 postings come first (on a global board, mostly one country's).
    const searches = ctx.locationAllowed ? targetSearches(first.facets, ctx.locationAllowed) : [];
    const byPath = new Map();
    for (const s of searches) {
      const r = await this.search(entry, ctx, s, { restart: true });
      for (const j of r.jobs) if (!byPath.has(j._workdayPath)) byPath.set(j._workdayPath, j);
      if (r.capped) ctx.log(`  ⚠ ${entry.name} · ${s.country || 'target cities'}: more than ${LIST_CAP} postings, the rest cannot be read`);
    }
    if (byPath.size > 0) {
      ctx.log(`  ${entry.name} · board larger than ${LIST_CAP} postings: read ${byPath.size} in your target locations`);
      return [...byPath.values()];
    }
    ctx.log(`  ⚠ ${entry.name} · board larger than ${LIST_CAP} postings and it can't be narrowed by location: the rest was not read`);
    return first.jobs;
  },

  /** Page through one search. A capped, unfiltered search stops at its first page when it can be narrowed. */
  async search(entry, ctx, { appliedFacets = {}, country = '' }, { restart = false } = {}) {
    // Workday states `total` on the FIRST page only; later pages say `total: 0`.
    // Remember the first stated total and page until it is reached, or an empty
    // page, or the page ceiling. (A tenant that never states one pages until an
    // empty page.)
    const all = [];
    let total = null;
    let facets = null;
    const body = (offset) => ({ appliedFacets, limit: PAGE_LIMIT, offset, searchText: '' });
    for (let page = 0; page < ctx.maxPages; page++) {
      const offset = page * PAGE_LIMIT;
      if (page > 0 || restart) await ctx.sleep(PAGE_DELAY_MS);
      let json;
      try {
        json = await ctx.postBoardJson(ctx.api.url, body(offset));
      } catch (err) {
        // The first page failing is the board failing: let it surface. In a later
        // search of a cut-off board (`restart`) it must not cost what was read.
        if ((page === 0 && !restart) || !err?.retryable) throw err;
        await ctx.sleep(RATE_LIMIT_PAUSE_MS);
        try {
          json = await ctx.postBoardJson(ctx.api.url, body(offset));
        } catch (again) {
          if (!again?.retryable) throw again;
          ctx.log(`  ⚠ ${entry.name} · stopped at page ${page + 1}${total ? ` of ${Math.ceil(total / PAGE_LIMIT)}` : ''} (${again.message}); kept the ${all.length} postings read`);
          break;
        }
      }
      const jobs = parseWorkday(json, entry.name, ctx.api.baseUrl, ctx.api.site, country);
      all.push(...jobs);
      if (total === null && Number(json.total) > 0) total = Number(json.total);
      facets ??= json.facets || [];
      if (page === 0 && !restart && total >= LIST_CAP && ctx.locationAllowed && targetSearches(facets, ctx.locationAllowed).length) break;
      if (jobs.length === 0) break;
      if (total !== null && all.length >= total) break;
    }
    return { jobs: all, facets, capped: total !== null && total >= LIST_CAP };
  },

  async enrich(jobs, ctx) {
    const listSuffix = /\/jobs$/;
    if (!listSuffix.test(ctx.api.url)) return jobs;
    const base = ctx.api.url.replace(listSuffix, '');
    // "3 Locations" names no place: only the detail can say, so those go first.
    // A posting listed somewhere the user does not look gets no request at all.
    const placeless = (j) => !j.location || /^\d+ Locations?$/i.test(j.location);
    const wanted = jobs.filter((j) => j._workdayPath && (placeless(j) || !ctx.locationAllowed || ctx.locationAllowed(j.location)));
    const todo = [...wanted.filter(placeless), ...wanted.filter((j) => !placeless(j))].slice(0, DETAIL_LIMIT);
    const byUrl = new Map();
    await ctx.parallel(todo.map((j) => async () => {
      try {
        const detail = await ctx.getJson(`${base}${j._workdayPath}`, { retries: 1 });
        byUrl.set(j.url, applyWorkdayDetail(j, detail));
      } catch { /* fail-open */ }
    }), DETAIL_CONCURRENCY);
    // Still "3 Locations": its place is unknown, which the location gate lets through.
    return jobs.map((j) => byUrl.get(j.url) || (placeless(j) ? { ...j, location: '' } : j));
  },
};
