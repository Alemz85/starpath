/**
 * google-careers — google.com/about/careers. The results page is rendered on
 * the server and carries its 20 postings as a JSON array; there is no public
 * API. Google files every job under a level, and reading all of them would be
 * hundreds of 1 MB pages, so only the early-career levels are read unless the
 * portals.yml entry says otherwise:
 *
 *   google_levels: [INTERN_AND_APPRENTICE, EARLY, MID]
 */
import { cleanId } from '../lib/listing-fields.mjs';

const RESULTS = 'https://www.google.com/about/careers/applications/jobs/results/';
export const DEFAULT_LEVELS = Object.freeze(['INTERN_AND_APPRENTICE', 'EARLY']);
const LEVEL_RE = /^[A-Z_]{3,40}$/;
export const PAGE_DELAY_MS = 500;

/** `{jobs, total}` from a results page, or null when the page has no job data. */
export function parseGoogle(html, companyName) {
  const m = /AF_initDataCallback\(\{key: 'ds:1', hash: '\d+', data:([\s\S]*?), sideChannel: \{\}\}\);/.exec(String(html));
  let data = null;
  try { data = m && JSON.parse(m[1]); } catch { /* layout changed */ }
  if (!Array.isArray(data)) return null;
  const jobs = (data[0] || []).map((j) => {
    const places = (j[9] || []).map((l) => l?.[0]).filter(Boolean);
    return {
      title: String(j[1] || '').trim(),
      url: j[0] ? `${RESULTS}${j[0]}` : '',
      company: companyName,
      location: places[0] || '',
      extraLocations: places.slice(1),
      postedDate: j[12]?.[0] ?? null, // epoch seconds
      deadline: null,
      externalId: cleanId(j[0]),
      requisitionId: '',
    };
  });
  return { jobs, total: Number(data[2]) || 0 };
}

export default {
  id: 'google-careers',

  detect(entry) {
    if (!/^https:\/\/(?:www\.google\.com\/about\/careers|careers\.google\.com)(?:\/|$)/i.test(String(entry.careers_url || ''))) return null;
    const levels = (Array.isArray(entry.google_levels) ? entry.google_levels : []).filter((l) => LEVEL_RE.test(l));
    return { url: RESULTS, levels: levels.length ? levels : [...DEFAULT_LEVELS] };
  },

  async fetch(entry, ctx) {
    const byId = new Map();
    for (const level of ctx.api.levels) {
      let read = 0;
      for (let page = 1; page <= ctx.maxPages; page++) {
        if (byId.size > 0 || page > 1) await ctx.sleep(PAGE_DELAY_MS);
        const res = await ctx.getBoardText(`${RESULTS}?target_level=${level}&page=${page}`);
        const r = res.status === 200 ? parseGoogle(res.text, entry.name) : null;
        if (!r) throw new Error(res.status === 200 ? 'no job data in the results page (layout changed?)' : `HTTP ${res.status}`);
        for (const j of r.jobs) byId.set(j.externalId, j);
        read += r.jobs.length;
        if (r.jobs.length === 0 || read >= r.total) break;
      }
    }
    return [...byId.values()];
  },
};
