/**
 * deel — jobs.deel.com/{company} job boards. No JSON endpoint is open to
 * scripts (robots.txt disallows /api/), but the board page carries every
 * posting in the data Next.js streams with it.
 */
import { cleanId } from '../lib/listing-fields.mjs';
import { safeSegment } from '../lib/ats-url.mjs';

const HOST = 'jobs.deel.com';
// Companies whose own careers page only leads to their Deel board.
const MOVED = { 'www.klarna.com/careers': 'klarna' };

/** Everything the page streams to the browser (`self.__next_f.push([1,"…"])`), joined. */
function streamedData(html) {
  let out = '';
  for (const m of String(html).matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try { out += JSON.parse(m[1]); } catch { /* not a string chunk */ }
  }
  return out;
}

/** The JSON array that starts at `text[from]` ('[') , or null. */
function arrayAt(text, from) {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) {
      try { return JSON.parse(text.slice(from, i + 1)); } catch { return null; }
    }
  }
  return null;
}

export function parseDeel(html, companyName, slug) {
  const data = streamedData(html);
  const key = '"jobPostings":[';
  const at = data.indexOf(key);
  const postings = at < 0 ? null : arrayAt(data, at + key.length - 1);
  if (!postings) return null;
  return postings.map((p) => {
    const [location = '', ...extraLocations] = (p.job?.jobLocations || [])
      .map((l) => [l?.location?.name, l?.location?.country?.name].filter(Boolean).join(', ')).filter(Boolean);
    return {
      title: p.title || '',
      url: p.id ? `https://${HOST}/${slug}/job-details/${p.id}/overview` : '',
      company: companyName,
      location,
      extraLocations,
      postedDate: p.createdAt || null,
      deadline: null,
      externalId: cleanId(p.id),
      requisitionId: '',
    };
  });
}

export default {
  id: 'deel',

  detect(entry) {
    const url = String(entry.careers_url || '').replace(/^https:\/\//i, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
    const slug = url.startsWith(`${HOST}/`) ? safeSegment(url.split('/')[1]) : MOVED[url];
    return slug ? { url: `https://${HOST}/${slug}`, slug } : null;
  },

  async fetch(entry, ctx) {
    const res = await ctx.getBoardText(ctx.api.url);
    const jobs = res.status === 200 ? parseDeel(res.text, entry.name, ctx.api.slug) : null;
    // Not "0 jobs": an unreadable page must show up as an error.
    if (!jobs) throw new Error(res.status === 200 ? 'no postings found in the page (layout changed?)' : `HTTP ${res.status}`);
    return jobs;
  },
};
