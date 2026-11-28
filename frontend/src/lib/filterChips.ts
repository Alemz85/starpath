// The Database search box shows every applied filter as a chip inside it:
// the facet rail's selections and the token filters typed into the box
// (`company:Acme`). Backspace in an empty box removes the most recent chip.
// Pure helpers: which chips a filter state has, how to remove one, the order
// they were applied in, and when typed text becomes a token chip.

import type { FacetFilters } from '@/components/shared/FacetSidebar'
import type { Liveness } from './scanHistory'
import { ELIGIBILITY_LABELS, type Eligibility, type Verdict } from '@/types'
import { VERDICT_LABELS } from './scoreBands'

export interface FilterChip {
  /** Stable id: `f:<facet>:<value>` for a facet, `t:<token>` for a token. */
  id: string
  /** What the chip reads, e.g. "Company: Acme". */
  label: string
}

const LIVENESS_LABEL: Record<Liveness, string> = { active: 'Active', stale: 'Stale', closed: 'Closed' }

type SetFacet = 'companies' | 'locations' | 'archetypes' | 'tiers' | 'verdicts' | 'eligibilities' | 'employmentTypes' | 'liveness'

// Display order of the facet groups when chips are listed fresh (the rail's order).
const SET_FACETS: ReadonlyArray<{ key: SetFacet; name: string; label: (v: string) => string }> = [
  { key: 'liveness',        name: 'Liveness',    label: v => LIVENESS_LABEL[v as Liveness] ?? v },
  { key: 'eligibilities',   name: 'Eligibility', label: v => ELIGIBILITY_LABELS[v as Eligibility] ?? v },
  { key: 'verdicts',        name: 'Verdict',     label: v => VERDICT_LABELS[v as Verdict] ?? v },
  { key: 'tiers',           name: 'Tier',        label: v => v },
  { key: 'companies',       name: 'Company',     label: v => v },
  { key: 'locations',       name: 'Location',    label: v => v },
  { key: 'archetypes',      name: 'Archetype',   label: v => v },
  { key: 'employmentTypes', name: 'Type',        label: v => v },
]

/** Liveness on its default (active only) is the baseline, not a filter. */
const livenessIsDefault = (l: ReadonlySet<Liveness>) => l.size === 1 && l.has('active')

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

function rangeLabel(name: string, min: number, max: number): string {
  if (min > 0 && max < 10) return `${name} ${fmt(min)}–${fmt(max)}`
  if (min > 0) return `${name} ≥ ${fmt(min)}`
  return `${name} ≤ ${fmt(max)}`
}

/** One chip per selected facet value, in the rail's order. */
export function facetChips(f: FacetFilters): FilterChip[] {
  const out: FilterChip[] = []
  for (const { key, name, label } of SET_FACETS) {
    if (key === 'liveness' && livenessIsDefault(f.liveness)) continue
    for (const v of f[key] as ReadonlySet<string>) {
      out.push({ id: `f:${key}:${v}`, label: `${name}: ${label(v)}` })
    }
  }
  if (f.matchMin > 0 || f.matchMax < 10) out.push({ id: 'f:match', label: rangeLabel('Match', f.matchMin, f.matchMax) })
  if (f.easeMin > 0 || f.easeMax < 10) out.push({ id: 'f:ease', label: rangeLabel('Ease', f.easeMin, f.easeMax) })
  return out
}

/** The filters with one facet chip removed. Removing the last liveness value
 *  falls back to the default (active only), as the rail does. */
export function removeFacetChip(f: FacetFilters, id: string): FacetFilters {
  if (id === 'f:match') return { ...f, matchMin: 0, matchMax: 10 }
  if (id === 'f:ease') return { ...f, easeMin: 0, easeMax: 10 }
  const m = /^f:([A-Za-z]+):([\s\S]*)$/.exec(id)
  if (!m) return f
  const key = m[1] as SetFacet
  if (!SET_FACETS.some(s => s.key === key)) return f
  const next = new Set(f[key] as ReadonlySet<string>)
  if (!next.delete(m[2])) return f
  if (key === 'liveness' && next.size === 0) next.add('active')
  return { ...f, [key]: next }
}

// ─── Token chips ─────────────────────────────────────────────────────────────

const TOKEN_KEYS: Record<string, string> = {
  company: 'Company', role: 'Role', tier: 'Tier', archetype: 'Archetype',
  location: 'Location', type: 'Type', verdict: 'Verdict',
  eligibility: 'Eligibility', elig: 'Eligibility',
  'min-match': 'Match ≥', minmatch: 'Match ≥', 'min-ease': 'Ease ≥', minease: 'Ease ≥',
}

const TOKEN_RE = /^([\w-]+):(?:"([^"]+)"|([^\s"]+))$/

/** A token's chip, or null when the text is not a complete known token. */
export function tokenChip(token: string): FilterChip | null {
  const m = TOKEN_RE.exec(token.trim())
  if (!m) return null
  const name = TOKEN_KEYS[m[1].toLowerCase()]
  if (!name) return null
  const value = m[2] ?? m[3]
  return { id: `t:${token.trim()}`, label: name.endsWith('≥') ? `${name} ${value}` : `${name}: ${value}` }
}

/**
 * When the box's text ends in a complete known token (`company:Acme`,
 * `company:"Big Co"`), split it off so it can become a chip: `{ token, rest }`,
 * where `rest` is the text before it. Null otherwise (free text, an unclosed
 * quote, an unknown key, or a key with no value yet).
 */
export function splitTrailingToken(text: string): { token: string; rest: string } | null {
  const m = /(^|\s)([\w-]+:(?:"[^"]+"|[^\s"]+))\s*$/.exec(text)
  if (!m) return null
  const token = m[2]
  if (!tokenChip(token)) return null
  return { token, rest: text.slice(0, m.index + m[1].length).trimEnd() }
}

// ─── Order ───────────────────────────────────────────────────────────────────

/** Chip ids in the order they were applied: ids still present keep their
 *  place, new ones go to the end (in the order given), gone ones drop out. */
export function reconcileChipOrder(prev: readonly string[], ids: readonly string[]): string[] {
  const live = new Set(ids)
  const kept = prev.filter(id => live.has(id))
  const seen = new Set(kept)
  for (const id of ids) if (!seen.has(id)) { kept.push(id); seen.add(id) }
  return kept
}
