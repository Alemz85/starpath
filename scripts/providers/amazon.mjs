/**
 * amazon — the public search JSON behind www.amazon.jobs (a career site, not an
 * ATS). The whole board is far over the API's 10,000-hit limit, so it is read
 * by country: the first request returns how many postings each place has, and
 * only countries the user's location list names (or has a city in) are paged.
 */
import { cleanId } from '../lib/listing-fields.mjs';
import { longDateToIso } from '../lib/site-posting.mjs';

const API = 'https://www.amazon.jobs/en/search.json';
const PAGE_LIMIT = 100;
export const PAGE_DELAY_MS = 250;

// The API filters on ISO-3 codes and lists cities under ISO-2 ("IE, D, Dublin").
const ISO3 = {
  AE: 'ARE', AT: 'AUT', AU: 'AUS', BE: 'BEL', BG: 'BGR', BR: 'BRA', CA: 'CAN', CH: 'CHE', CL: 'CHL', CN: 'CHN', CO: 'COL',
  CR: 'CRI', CZ: 'CZE', DE: 'DEU', DK: 'DNK', EE: 'EST', EG: 'EGY', ES: 'ESP', FI: 'FIN', FR: 'FRA', GB: 'GBR', GR: 'GRC',
  HK: 'HKG', HR: 'HRV', HU: 'HUN', ID: 'IDN', IE: 'IRL', IL: 'ISR', IN: 'IND', IT: 'ITA', JO: 'JOR', JP: 'JPN', KR: 'KOR',
  LT: 'LTU', LU: 'LUX', LV: 'LVA', MA: 'MAR', MX: 'MEX', MY: 'MYS', NL: 'NLD', NO: 'NOR', NZ: 'NZL', PH: 'PHL', PL: 'POL',
  PT: 'PRT', RO: 'ROU', SA: 'SAU', SE: 'SWE', SG: 'SGP', SI: 'SVN', SK: 'SVK', TH: 'THA', TR: 'TUR', TW: 'TWN', UA: 'UKR',
  US: 'USA', VN: 'VNM', ZA: 'ZAF',
};
const ISO2 = Object.fromEntries(Object.entries(ISO3).map(([a, b]) => [b, a]));
const names = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = (iso3) => (ISO2[iso3] ? names.of(ISO2[iso3]) : iso3 || '');

const facet = (json, name) => (json?.facets?.[`${name}_facet`] || []).flatMap((o) => Object.entries(o || {}));

/**
 * The ISO-3 codes worth reading: the country is allowed, or an allowed city is
 * in it. A city name several countries share counts for the one with the most
 * postings there, so a London in Kentucky does not pull in all of the US.
 */
export function targetCountries(json, locationAllowed) {
  const home = new Map(); // allowed city → [country, postings]
  for (const [label, count] of facet(json, 'location')) {
    const parts = label.split(',').map((s) => s.trim());
    const city = parts.at(-1);
    if (parts.length < 2 || !locationAllowed(city)) continue;
    if (!(home.get(city)?.[1] >= count)) home.set(city, [ISO3[parts[0]], count]);
  }
  const withCity = new Set([...home.values()].map(([iso3]) => iso3));
  return facet(json, 'normalized_country_code').map(([iso3]) => iso3)
    .filter((iso3) => withCity.has(iso3) || locationAllowed(countryName(iso3)));
}

function place(raw) {
  let l = raw;
  if (typeof raw === 'string') { try { l = JSON.parse(raw); } catch { return ''; } }
  const city = l?.normalizedCityName || l?.city;
  return [city, countryName(l?.normalizedCountryCode || l?.countryIso3a)].filter(Boolean).join(', ');
}

export function parseAmazon(json, companyName) {
  return (json?.jobs || []).map((j) => {
    const [first = '', ...more] = [...new Set((j.locations || []).map(place).filter(Boolean))];
    return {
      title: j.title || '',
      // No slug: it changes with the title, the number does not.
      url: j.id_icims ? `https://www.amazon.jobs/en/jobs/${j.id_icims}` : '',
      company: companyName,
      location: first || [j.city, countryName(j.country_code)].filter(Boolean).join(', '),
      extraLocations: more,
      postedDate: longDateToIso(j.posted_date),
      deadline: null,
      externalId: cleanId(j.id_icims),
      requisitionId: '',
    };
  });
}

export default {
  id: 'amazon',
  boardFeed: Object.freeze({ timeoutMs: 30_000 }),

  detect(entry) {
    return /^https:\/\/(?:www\.)?amazon\.jobs(?:\/|$)/i.test(String(entry.careers_url || '')) ? { url: API } : null;
  },

  async fetch(entry, ctx) {
    const probe = await ctx.getBoardJson(`${API}?result_limit=1&facets[]=normalized_country_code&facets[]=location`);
    const countries = ctx.locationAllowed ? targetCountries(probe, ctx.locationAllowed) : [];
    if (ctx.locationAllowed && countries.length === 0) return [];
    const where = countries.map((c) => `&normalized_country_code[]=${c}`).join('');
    const all = [];
    for (let page = 0; page < ctx.maxPages; page++) {
      await ctx.sleep(PAGE_DELAY_MS);
      const json = await ctx.getBoardJson(`${API}?result_limit=${PAGE_LIMIT}&offset=${page * PAGE_LIMIT}&sort=recent${where}`);
      const jobs = parseAmazon(json, entry.name);
      all.push(...jobs);
      if (jobs.length === 0 || all.length >= Number(json.hits || 0)) break;
    }
    return all;
  },
};
