// Adding a pasted URL to data/pipeline.md: a markdown checklist under a
// `## Pending` header. Pure (text in, text out); AddListingModal does the I/O.

import { normalizeUrl } from '@/lib/listingUrl'

/** `added`: a new line was written. `pending` / `done`: the URL already has a
 *  line, still open or ticked off, and the text is unchanged. */
export type InboxOutcome = 'added' | 'pending' | 'done'

export function addToInbox(current: string, url: string): { next: string; outcome: InboxOutcome } {
  // Dedup against existing checklist lines using the same normalization the
  // modal uses for its warnings — a URL pasted with a different tracking tag
  // or a trailing slash must not create a second inbox entry. We match the
  // first non-space token after a `- [ ]` / `- [x]` checkbox (the URL).
  const target = normalizeUrl(url)
  const same = [...current.matchAll(/-\s*\[([ xX])\]\s*(\S+)/g)].filter(m => normalizeUrl(m[2]) === target)
  if (same.length > 0) return { next: current, outcome: same.some(m => m[1] === ' ') ? 'pending' : 'done' }

  // No file yet (fresh repo): seed the canonical template, so the Pending
  // section is in the right shape for downstream parsers.
  if (!current.trim()) {
    return {
      outcome: 'added',
      next: [
        '# Pipeline — Pending Evaluations',
        '',
        '<!-- URLs to process. Format: - [ ] {url} | {company} | {title} -->',
        '',
        '## Pending',
        '',
        `- [ ] ${url}`,
        '',
      ].join('\n'),
    }
  }
  // Right under the heading: most recent first reads more naturally for a
  // user-curated paste. (A function, so a `$` in the URL stays literal.)
  if (/^##\s+Pending\s*$/m.test(current)) {
    return { outcome: 'added', next: current.replace(/^(##\s+Pending\s*\n)/m, head => `${head}\n- [ ] ${url}\n`) }
  }
  // No Pending section yet — append one without clobbering what the file has.
  return { outcome: 'added', next: current.trimEnd() + `\n\n## Pending\n\n- [ ] ${url}\n` }
}
