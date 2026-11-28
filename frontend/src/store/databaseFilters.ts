import { create } from 'zustand'
import { type FacetFilters, EMPTY_FILTERS } from '@/components/shared/FacetSidebar'
import { facetChips, reconcileChipOrder, removeFacetChip, tokenChip } from '@/lib/filterChips'

// Persists the Database tab's filter UI across tab switches. Without
// this, switching to Reports / Trends / etc and back resets the user's
// chip selections and search query — the user explicitly flagged that
// as a friction point.
//
// Lives in a small Zustand store rather than lifting state to AppShell
// so DatabaseView and the FacetSidebar stay decoupled from the layout.
//
// The search box shows every applied filter as a chip (lib/filterChips):
// facet selections, plus token filters the user typed and committed
// (`tokens`, e.g. `company:Acme`). `query` is only the text still being
// typed. `chipOrder` remembers the order chips were applied in, so
// Backspace in an empty box removes the most recent one.

interface DatabaseFiltersState {
  filters: FacetFilters
  /** Committed token filters, shown as chips (`company:Acme`). */
  tokens: string[]
  /** The text still in the search box (free text or a token being typed). */
  query: string
  /** Every chip id, oldest first. */
  chipOrder: string[]
  showClosed: boolean
  /** Show listings the user hid (they are dimmed and offer Unhide). */
  showHidden: boolean
  setFilters: (f: FacetFilters) => void
  setQuery: (q: string) => void
  /** Turn a complete token into a chip. */
  addToken: (token: string) => void
  /** Remove one chip (facet or token) by id. */
  removeChip: (id: string) => void
  /** Remove the most recently applied chip; false when there is none. */
  removeLastChip: () => boolean
  setShowClosed: (b: boolean) => void
  setShowHidden: (b: boolean) => void
  /** Apply a navigate(view, databaseFilter) hop. Accepts either a bare
   *  company name (legacy: CmdK passes "Acme Corp" → becomes
   *  `company:Acme Corp`) or a tokenized query (`archetype:Backend
   *  Engineer`, `tier:T1`, `location:Berlin`, etc.) and uses it
   *  verbatim. Show-closed is forced on so the navigated-to filter
   *  always returns rows even when the user had closed listings hidden. */
  applyCommandKFilter: (input: string) => void
  /** Clear every filter chip and the text; `keepToggles` leaves Show
   *  unscored / Show hidden as they are (the search box's clear button). */
  reset: (opts?: { keepToggles?: boolean }) => void
}

const TOKEN_PREFIX_RE = /^(company|role|archetype|tier|verdict|eligibility|elig|location|type|min-match|minmatch|min-ease|minease|liveness):/i

/** A navigated-to filter as one token: values with spaces get quoted so the
 *  token parser reads them whole (`company:"Acme Corp"`). */
export function hopToken(input: string): string {
  const raw = TOKEN_PREFIX_RE.test(input) ? input : `company:${input}`
  const i = raw.indexOf(':')
  const key = raw.slice(0, i)
  const value = raw.slice(i + 1).trim().replace(/^"(.*)"$/, '$1')
  return /\s/.test(value) ? `${key}:"${value}"` : `${key}:${value}`
}

const chipIds = (filters: FacetFilters, tokens: readonly string[]) => [
  ...facetChips(filters).map(c => c.id),
  ...tokens.map(t => `t:${t}`),
]

/** Every chip of the given state, in the order applied. */
export function orderedChips(s: Pick<DatabaseFiltersState, 'filters' | 'tokens' | 'chipOrder'>) {
  const all = [...facetChips(s.filters), ...s.tokens.map(t => tokenChip(t) ?? { id: `t:${t}`, label: t })]
  const byId = new Map(all.map(c => [c.id, c]))
  return reconcileChipOrder(s.chipOrder, all.map(c => c.id)).map(id => byId.get(id)!).filter(Boolean)
}

/** The query the token parser reads: committed tokens plus the typed text. */
export function effectiveQuery(s: Pick<DatabaseFiltersState, 'tokens' | 'query'>): string {
  return [...s.tokens, s.query].filter(Boolean).join(' ')
}

export const useDatabaseFilters = create<DatabaseFiltersState>((set, get) => ({
  filters:    EMPTY_FILTERS,
  tokens:     [],
  query:      '',
  chipOrder:  [],
  showClosed: false,
  showHidden: false,
  setFilters: (filters) => set(s => ({
    filters,
    chipOrder: reconcileChipOrder(s.chipOrder, chipIds(filters, s.tokens)),
  })),
  setQuery: (query) => set({ query }),
  addToken: (token) => set(s => {
    const tokens = [...s.tokens.filter(t => t !== token), token]
    return { tokens, chipOrder: reconcileChipOrder(s.chipOrder.filter(id => id !== `t:${token}`), chipIds(s.filters, tokens)) }
  }),
  removeChip: (id) => set(s => {
    const tokens = id.startsWith('t:') ? s.tokens.filter(t => `t:${t}` !== id) : s.tokens
    const filters = id.startsWith('f:') ? removeFacetChip(s.filters, id) : s.filters
    return { tokens, filters, chipOrder: reconcileChipOrder(s.chipOrder, chipIds(filters, tokens)) }
  }),
  removeLastChip: () => {
    const chips = orderedChips(get())
    const last = chips[chips.length - 1]
    if (!last) return false
    get().removeChip(last.id)
    return true
  },
  setShowClosed: (showClosed) => set({ showClosed }),
  setShowHidden: (showHidden) => set({ showHidden }),
  applyCommandKFilter: (input) => {
    const token = hopToken(input)
    set({
      filters: EMPTY_FILTERS,
      tokens:  [token],
      query:   '',
      chipOrder: [`t:${token}`],
      showClosed: true,
    })
  },
  reset: (opts) => set(opts?.keepToggles
    ? { filters: EMPTY_FILTERS, tokens: [], query: '', chipOrder: [] }
    : { filters: EMPTY_FILTERS, tokens: [], query: '', chipOrder: [], showClosed: false, showHidden: false }),
}))
