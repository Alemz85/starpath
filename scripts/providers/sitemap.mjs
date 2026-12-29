/**
 * sitemap — company career sites that publish their postings in a public
 * sitemap (the list and its URL rules: lib/sitemap-sites.mjs). The sitemap
 * gives the URL, a title rebuilt from the slug and, on some sites, the city.
 * `enrich` opens the page of postings that are new, for the real title, place
 * and dates.
 */
import { sitemapSiteFor } from '../lib/sitemap-sites.mjs';
import { jobPostingsFromJsonLd, htmlToText } from '../lib/liveness-ladder.mjs';
import { resolveDeadline } from '../lib/listing-fields.mjs';
import { parsePostingDate } from '../scan-core.mjs';

export const DETAIL_LIMIT = 40;
const DETAIL_CONCURRENCY = 3;

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
/** "NL" → "Netherlands": a location list names countries, not codes. */
const country = (v) => {
  const s = String((typeof v === 'object' ? v?.name : v) || '').trim();
  return /^[A-Z]{2}$/.test(s) ? regionNames.of(s) : s;
};

const attr = (s) => s.replace(/&amp;/g, '&');

export function parseSitemap(xml, site, companyName) {
  const jobs = new Map();
  for (const m of String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    let url;
    try { url = new URL(attr(m[1])); } catch { continue; }
    const p = site.parse(url.pathname);
    if (!p || jobs.has(p.id)) continue;
    if (site.pageHost) url.hostname = site.pageHost;
    jobs.set(p.id, {
      title: p.title, url: url.toString(), company: companyName, location: p.location || '',
      postedDate: null, deadline: null, externalId: p.id, requisitionId: '',
    });
  }
  return [...jobs.values()];
}

const isoDay = (v) => {
  const d = v ? parsePostingDate(v) : null;
  return d && d < '2100' ? d : null; // "9999-12-31" means no end date
};

/** Real title, place and dates from a posting page: JSON-LD, else schema.org microdata. */
export function applyPageDetail(job, html) {
  const ld = jobPostingsFromJsonLd(html)[0];
  if (ld) {
    const places = [].concat(ld.jobLocation || []).map((l) => {
      const a = l?.address || {};
      return [a.addressLocality, country(a.addressCountry)].filter(Boolean).join(', ');
    }).filter(Boolean);
    return {
      ...job,
      title: htmlToText(String(ld.title || '')) || job.title,
      location: places[0] || job.location,
      extraLocations: places.slice(1),
      postedDate: isoDay(ld.datePosted) || job.postedDate,
      deadline: resolveDeadline([isoDay(ld.validThrough)]) || job.deadline,
    };
  }
  const meta = (name) => new RegExp(`itemprop="${name}"\\s+content="([^"]*)"`).exec(html)?.[1] || '';
  const title = /itemprop="title"[^>]*>([^<]+)</.exec(html)?.[1];
  return {
    ...job,
    title: title ? htmlToText(title) : job.title,
    location: htmlToText(meta('streetAddress')) || job.location,
    postedDate: isoDay(meta('datePosted')) || job.postedDate,
    deadline: resolveDeadline([isoDay(meta('validThrough'))]) || job.deadline,
  };
}

export default {
  id: 'sitemap',
  boardFeed: Object.freeze({ timeoutMs: 30_000 }),

  detect(entry) {
    const site = sitemapSiteFor(entry.careers_url);
    return site ? { url: site.sitemaps[0], site } : null;
  },

  async fetch(entry, ctx) {
    const all = [];
    for (const url of ctx.api.site.sitemaps) {
      const res = await ctx.getBoardText(url);
      if (res.status !== 200) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      all.push(...parseSitemap(res.text, ctx.api.site, entry.name));
    }
    // An empty sitemap is a changed site, not a company with no jobs.
    if (all.length === 0) throw new Error('no postings in the sitemap (layout changed?)');
    return all;
  },

  async enrich(jobs, ctx) {
    if (!ctx.api.site.detail) return jobs;
    // Where the URL names the city, only ask about cities the user looks at.
    const wanted = jobs.filter((j) => !j.location || !ctx.locationAllowed || ctx.locationAllowed(j.location));
    const byUrl = new Map();
    await ctx.parallel(wanted.slice(0, DETAIL_LIMIT).map((j) => async () => {
      try {
        const res = await ctx.getText(j.url);
        if (res.status === 200) byUrl.set(j.url, applyPageDetail(j, res.text));
      } catch { /* the posting stays as the sitemap described it */ }
    }), DETAIL_CONCURRENCY);
    return jobs.map((j) => byUrl.get(j.url) || j);
  },
};
