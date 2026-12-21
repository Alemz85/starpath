'use client'

// The "add an offer" affordance: a button that opens a picker with two paths —
//   • prefill from an evaluated role (searchable list of the score-history
//     corpus, ranked by Priority) — fit/growth/brand/comp come from the eval;
//   • a blank offer the user scores by hand.
// Roles already added to the current comparison are disabled in the list so the
// user can't double-add the same entity.
//
// Keyboard: opening focuses the search box; ↓ / ↑ move through the rows (the
// search box is the row above the first), Enter in the search box takes the
// first match, Escape closes and hands focus back to the button. The panel
// opens from its button (`animate-pop-in`, origin at the corner it hangs
// from) and above it when there is no room below.

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Plus, Search, FilePlus2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { PickableRole } from '@/lib/offerDrafts'
import { MatchEase } from '@/components/shared/MatchEase'
import { Button } from '@/components/ui'

interface AddOfferMenuProps {
  roles: PickableRole[]
  /** sourceKeys already present in the comparison — those rows are disabled. */
  usedKeys: Set<string>
  onPickRole: (role: PickableRole) => void
  onAddBlank: () => void
  /** Header (`end`: the panel's right edge on the button's) or a centred
   *  empty state (`center`). */
  align?: 'end' | 'center'
  tone?: 'primary' | 'secondary'
  size?: 'sm' | 'md'
}

// The panel's full height (blank row + search + list) — used to decide
// whether it fits below the button.
const PANEL_HEIGHT = 380

export function AddOfferMenu({
  roles, usedKeys, onPickRole, onAddBlank, align = 'end', tone = 'primary', size = 'sm',
}: AddOfferMenuProps) {
  const [open, setOpen] = useState(false)
  const [above, setAbove] = useState(false)
  const [query, setQuery] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const panelId = useId()

  const close = (refocus: boolean) => {
    setOpen(false)
    setQuery('')
    if (refocus) trigger.current?.focus()
  }

  // Before paint: open above the button when the window has no room below.
  useLayoutEffect(() => {
    if (!open || !trigger.current) return
    const r = trigger.current.getBoundingClientRect()
    setAbove(window.innerHeight - r.bottom < PANEL_HEIGHT && r.top > window.innerHeight - r.bottom)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDocDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close(false)
    }
    document.addEventListener('mousedown', onDocDown)
    ;(inputRef.current ?? panel.current?.querySelector<HTMLElement>('button'))?.focus()
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [open])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q
      ? roles.filter((r) => `${r.company} ${r.role}`.toLowerCase().includes(q))
      : roles
    return list.slice(0, 50)
  }, [roles, query])

  const pick = (r: PickableRole) => {
    onPickRole(r)
    close(true)
  }

  // Arrow keys walk the panel's enabled rows, the search box included.
  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(true)
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const stops = [...(panel.current?.querySelectorAll<HTMLElement>('[data-stop]:not([disabled])') ?? [])]
    if (stops.length === 0) return
    e.preventDefault()
    const at = stops.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown'
      ? stops[Math.min(stops.length - 1, at + 1)]
      : stops[Math.max(0, at - 1)]
    next?.focus()
  }

  return (
    <div className="relative" ref={ref}>
      <Button
        ref={trigger}
        tone={tone}
        size={size}
        icon={<Plus size={13} aria-hidden />}
        onClick={() => (open ? close(false) : setOpen(true))}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
      >
        Add offer…
      </Button>

      {open && (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label="Add an offer"
          onKeyDown={onPanelKey}
          className={cn(
            'absolute w-[440px] z-30 rounded-xl border border-border-default bg-bg-base shadow-menu overflow-hidden text-left animate-pop-in',
            above ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
            align === 'end' && (above ? 'right-0 origin-bottom-right' : 'right-0 origin-top-right'),
            // Centred with a margin, not a translate: the pop-in keyframe owns `transform`.
            align === 'center' && (above ? 'left-1/2 -ml-[220px] origin-bottom' : 'left-1/2 -ml-[220px] origin-top'),
          )}
        >
          {/* Blank-offer path */}
          <div className="p-1 border-b border-border-default">
            <button
              type="button"
              data-stop
              onClick={() => {
                onAddBlank()
                close(true)
              }}
              className="w-full h-8 flex items-center gap-2 px-2 rounded text-left hover:bg-bg-elevated focus-visible:bg-bg-elevated focus-visible:outline-none transition-colors duration-150 ease-quart"
            >
              <FilePlus2 size={14} className="text-text-3 shrink-0" aria-hidden />
              <span className="text-body text-text-1 shrink-0">Blank offer</span>
              <span className="text-label text-text-3 truncate">Score all six factors by hand</span>
            </button>
          </div>

          {roles.length > 0 && (
            <>
              <div className="flex items-center gap-2 h-9 px-3 border-b border-border-default">
                <Search size={14} className="text-text-3 shrink-0" aria-hidden />
                <input
                  ref={inputRef}
                  data-stop
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return
                    e.preventDefault()
                    const first = filtered.find((r) => !usedKeys.has(r.key))
                    if (first) pick(first)
                  }}
                  placeholder="Prefill from an evaluated role…"
                  aria-label="Search evaluated roles"
                  className="flex-1 min-w-0 bg-transparent outline-none text-body text-text-1 placeholder:text-text-4"
                  spellCheck={false}
                />
              </div>
              <div className="max-h-72 overflow-y-auto p-1" role="list">
                {filtered.length === 0 ? (
                  <p className="px-2 py-3 text-label text-text-3">No evaluated role matches “{query.trim()}”.</p>
                ) : (
                  filtered.map((r) => {
                    const used = usedKeys.has(r.key)
                    return (
                      <button
                        type="button"
                        role="listitem"
                        data-stop
                        key={r.key}
                        disabled={used}
                        onClick={() => pick(r)}
                        className={cn(
                          'w-full h-9 flex items-center gap-3 px-2 rounded text-left transition-colors duration-150 ease-quart',
                          'focus-visible:outline-none',
                          used ? 'cursor-default' : 'hover:bg-bg-elevated focus-visible:bg-bg-elevated',
                        )}
                        title={`${r.company} — ${r.role || '—'}`}
                      >
                        <span className={cn('min-w-0 flex-1 flex items-baseline gap-1.5', used && 'opacity-60')}>
                          <span className="text-body text-text-1 truncate shrink-0 max-w-[55%]">{r.company}</span>
                          <span className="text-label text-text-3 truncate">{r.role || '—'}</span>
                        </span>
                        {used
                          ? <span className="text-label text-text-3 shrink-0">Added</span>
                          : <MatchEase match={r.match} ease={r.ease} size="sm" className="shrink-0" />}
                      </button>
                    )
                  })
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
