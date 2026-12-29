/**
 * sitemap-sites.mjs — company career sites with no job API that publish every
 * open posting in a public sitemap (scripts/providers/sitemap.mjs reads them).
 *
 * Reference data: one row per site, used only when the user tracks that company
 * (`careers_url` on `site`). `parse(path)` turns a posting's URL path into
 * `{id, title, location?}`, or null for any other page. `detail: true` = the
 * posting page states its place, so it is fetched for new postings.
 * `cityFirst: true` = a worldwide list whose titles start with the city; only
 * the cities of the portals.yml entry (`cities: ["Lyon", "Porto"]`), else those
 * the location list allows, are kept.
 *
 * Only sites whose robots.txt allows it and whose pages answer a script belong
 * here. A sitemap with neither titles nor places in it is no use: every title
 * would need a page request.
 */

const words = (slug) => {
  let s = slug;
  try { s = decodeURIComponent(slug); } catch { /* keep as written */ }
  const text = s.replace(/&amp;/g, '&').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.replace(/(^|[\s(/&])(\p{Ll})/gu, (_, a, b) => a + b.toUpperCase());
};

// Radancy career sites: /en/job/{city}/{title}/{org}/{id}
const radancy = (path) => {
  const m = /^\/en\/job\/([^/]+)\/([^/]+)\/\d+\/(\d+)\/?$/.exec(path);
  return m && { id: m[3], title: words(m[2]), location: words(m[1]) };
};

export const SITEMAP_SITES = Object.freeze([
  {
    site: 'careers.klm.com', sitemaps: ['https://vacancy.klm.com/sitemap.xml'], detail: true,
    // SuccessFactors: /KLM/job/{Place-Title}/{id}/ — the place is only told apart on the page.
    parse: (path) => { const m = /\/job\/([^/]+)\/(\d+)\/?$/.exec(path); return m && { id: m[2], title: words(m[1]) }; },
  },
  {
    site: 'careers.ey.com', sitemaps: ['https://careers.ey.com/sitemap.xml'], detail: true, cityFirst: true,
    // SuccessFactors again: /ey/job/{City-Title-Postcode}/{id}/
    parse: (path) => { const m = /\/job\/([^/]+)\/(\d+)\/?$/.exec(path); return m && { id: m[2], title: words(m[1]) }; },
  },
  { site: 'careers.ing.com', sitemaps: ['https://careers.ing.com/en/sitemap.xml'], detail: true, parse: radancy },
  { site: 'careers.loreal.com', sitemaps: ['https://careers.loreal.com/en/sitemap.xml'], detail: true, parse: radancy },
  {
    site: 'careers.aholddelhaize.com', sitemaps: ['https://careers.aholddelhaize.com/sitemap.vacancy.xml'], detail: true,
    parse: (path) => { const m = /^\/vacancy\/(\d+)\/([^/]+)\/?$/.exec(path); return m && { id: m[1], title: words(m[2]) }; },
  },
  {
    site: 'jobs.picnic.app', sitemaps: ['https://jobs.picnic.app/sitemap/vacancies.xml'], detail: false,
    // /en/vacancies/{CODE}/{team}/{title}/{city}/{region}/{country}; other languages repeat the same codes.
    parse: (path) => {
      const m = /^\/en\/vacancies\/([A-Z0-9]{6,12})\/[^/]+\/([^/]+)\/([^/]+)\/[^/]+\/([^/]+)\/?$/.exec(path);
      return m && { id: m[1], title: words(m[2]), location: `${words(m[3])}, ${words(m[4])}` };
    },
  },
  {
    site: 'factorialhr.com', sitemaps: ['https://careers.factorial.com/sitemap.xml'], detail: true,
    parse: (path) => { const m = /^\/job_posting\/([^/]+?)-(\d{3,})\/?$/.exec(path); return m && { id: m[2], title: words(m[1]) }; },
    // The sitemap still names the old host, which only redirects.
    pageHost: 'careers.factorial.com',
  },
  {
    site: 'careers.bunq.com', sitemaps: ['https://careers.bunq.com/sitemap.xml'], detail: false,
    // The slug is the only id; a trailing "-3" counts re-uses of the title.
    parse: (path) => { const m = /^\/positions\/([a-z0-9-]+)\/?$/.exec(path); return m && { id: m[1], title: words(m[1].replace(/-\d+$/, '')) }; },
  },
]);

const hostOf = (url) => { try { return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

/** The row for a portals.yml `careers_url`, or null. */
export function sitemapSiteFor(careersUrl) {
  const host = hostOf(careersUrl);
  return SITEMAP_SITES.find((s) => host === s.site || (s.pageHost && host === s.pageHost)) || null;
}

/** Every host the provider may read: the sitemaps' own and the posting pages'. */
export const SITEMAP_HOSTS = Object.freeze([...new Set(SITEMAP_SITES.flatMap((s) => [...s.sitemaps.map((u) => new URL(u).hostname), s.pageHost].filter(Boolean)))]);
