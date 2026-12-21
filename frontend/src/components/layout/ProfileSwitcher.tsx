'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useNavStore } from '@/store/nav'
import { useProfilesStore } from '@/store/profiles'
import { profileInitial, formatProfileCounts, type ProfileInfo } from '@/lib/profiles'
import { OrbitalLoader } from '@/components/ui/orbital-loader'
import { Tip } from '@/components/ui/tooltip'

// Workspace switcher — sits directly under the wordmark row in the sidebar.
// Expanded: a full-width row (same visual weight as the Search row below it)
// showing the active profile; collapsed: the profile initial in a circle.
// Click → popover listing every profile with counts, switch on click, plus a
// "New profile…" jump to the Settings profiles section. Hidden entirely on
// pre-migration repos (profile:list reports no profiles).

const POPOVER_WIDTH = 240

// onNav: the circle sits on the sidebar (theme night) rather than in the
// light popover card, so it takes the sidebar's count colours.
function InitialCircle({ profile, onNav = false }: { profile: { label?: string; slug: string }; onNav?: boolean }) {
  return (
    <span
      className={cn('w-[18px] h-[18px] rounded-full text-micro font-semibold flex items-center justify-center shrink-0', onNav ? 'bg-nav-count-bg text-nav-count-text' : 'bg-accent-soft text-accent-text')}
      aria-hidden
    >
      {profileInitial(profile)}
    </span>
  )
}

export function ProfileSwitcher({ expanded }: { expanded: boolean }) {
  const profiles = useProfilesStore(s => s.profiles)
  const loaded = useProfilesStore(s => s.loaded)
  const switching = useProfilesStore(s => s.switching)
  const lastFailure = useProfilesStore(s => s.lastFailure)
  const load = useProfilesStore(s => s.load)
  const switchTo = useProfilesStore(s => s.switchTo)
  const navigate = useNavStore(s => s.navigate)

  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)

  useEffect(() => { void load() }, [load])

  // The anchor is measured at open time — a width toggle invalidates it.
  useEffect(() => { setOpen(false) }, [expanded])

  // Outside-click (deferred so the opening click doesn't instantly close)
  // + Escape — same idiom as RowActionPopover.
  useEffect(() => {
    if (!open) return
    const onDocMouseDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btnRef.current?.focus(); return }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
      const items = Array.from(popRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])
      if (items.length === 0) return
      e.preventDefault()
      const at = items.indexOf(document.activeElement as HTMLButtonElement)
      const next = e.key === 'Home' ? 0
        : e.key === 'End' ? items.length - 1
        : e.key === 'ArrowDown' ? (at + 1) % items.length
        : (at - 1 + items.length) % items.length
      items[next].focus()
    }
    // A menu takes focus on open: the first item you could pick.
    popRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus()
    const timer = window.setTimeout(() => document.addEventListener('mousedown', onDocMouseDown), 0)
    document.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!loaded || profiles.length === 0) return null

  const active = profiles.find(p => p.active) ?? null

  const toggle = () => {
    const r = btnRef.current?.getBoundingClientRect()
    if (r) {
      const vh = window.innerHeight
      const raw = expanded
        ? { left: Math.round(r.left), top: Math.round(r.bottom + 6) }
        : { left: Math.round(r.right + 8), top: Math.round(r.top) }
      // Rough clamp so a long list near the bottom edge stays on screen;
      // the list itself scrolls past ~6 profiles.
      setAnchor({ left: raw.left, top: Math.min(raw.top, Math.max(8, vh - 360)) })
    }
    setOpen(o => !o)
  }

  const handleSwitch = async (p: ProfileInfo) => {
    if (p.active) return
    const res = await switchTo(p.slug)
    if (res.ok) setOpen(false)
    // On refusal the popover stays open — lastFailure renders below the list.
  }

  return (
    <div className="pt-2 px-2">
      <Tip label={expanded ? null : (active ? `Profile: ${active.label || active.slug}` : 'Profiles')} side="right">
      <button
        ref={btnRef}
        onClick={toggle}
        disabled={!!switching}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={active ? `Profile: ${active.label || active.slug}` : 'Profiles'}
        className={cn(
          // Same row in both forms: the initial stays put, the name fades and
          // the rail clips it, so the nav below never jumps mid-fold.
          'w-full h-7 flex items-center gap-2 px-2.5 rounded overflow-hidden whitespace-nowrap text-label font-medium',
          'text-nav-text transition-colors duration-150 ease-quart',
          '[&:not(:disabled)]:hover:text-nav-strong [&:not(:disabled)]:hover:bg-nav-hover-bg disabled:cursor-default',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-nav-accent/70',
          open && 'bg-nav-hover-bg text-nav-strong',
        )}
      >
        {switching
          ? <OrbitalLoader size={18} rings={2} className="shrink-0" />
          : active
            ? <InitialCircle profile={active} onNav />
            : <span className="w-[18px] text-center text-nav-faint shrink-0" aria-hidden>—</span>}
        <span
          className={cn('flex-1 min-w-0 flex items-center gap-2 transition-opacity duration-150 ease-quart', expanded ? 'opacity-100' : 'opacity-0')}
          aria-hidden
        >
          <span className="flex-1 min-w-0 text-left truncate">
            {switching ? 'Switching…' : active ? active.label || active.slug : 'No active profile'}
          </span>
          <ChevronDown
            size={12}
            className={cn('text-nav-faint shrink-0 transition-transform duration-200 ease-quart', open && 'rotate-180')}
          />
        </span>
      </button>
      </Tip>

      {open && anchor && (
        <div
          ref={popRef}
          role="menu"
          aria-label="Profiles"
          // Menus float like the context menu: 18px radius, menu shadow, a
          // 140ms pop from the corner they hang from (DESIGN-meta § 4, § 9).
          className={cn(
            'fixed z-50 overflow-hidden rounded-xl border border-border-default bg-bg-base shadow-menu animate-pop-in',
            expanded ? 'origin-top-left' : 'origin-left',
          )}
          style={{ left: anchor.left, top: anchor.top, width: POPOVER_WIDTH }}
        >
          <div className="label px-3 pt-2.5 pb-1">Profiles</div>
          <div className="max-h-60 overflow-y-auto p-1 pt-0">
            {profiles.map(p => (
              <button
                key={p.slug}
                role="menuitem"
                disabled={!!switching || p.active}
                onClick={() => void handleSwitch(p)}
                className={cn(
                  'w-full min-h-8 flex items-center gap-2 px-2 py-1 rounded text-left transition-colors duration-150 ease-quart',
                  'focus-visible:outline-none focus-visible:bg-bg-elevated',
                  p.active ? 'cursor-default' : 'hover:bg-bg-elevated',
                  switching && switching !== p.slug && 'opacity-50',
                )}
              >
                <InitialCircle profile={p} />
                <span className="flex-1 min-w-0">
                  <span className="block text-label font-medium text-text-1 truncate">{p.label || p.slug}</span>
                  <span className="block text-label text-text-3 truncate">{formatProfileCounts(p.counts)}</span>
                </span>
                {p.active && <Check size={13} className="text-accent-text shrink-0" aria-hidden />}
                {p.active && <span className="sr-only">(active)</span>}
                {switching === p.slug && <OrbitalLoader size={14} rings={2} className="shrink-0" />}
              </button>
            ))}
          </div>

          {lastFailure && (
            <div className="px-3 py-2 border-t border-border-default" role="alert">
              <p className="text-label font-medium text-danger">Switch to {lastFailure.slug} refused</p>
              {lastFailure.lines.map((line, i) => (
                <p key={i} className="text-label text-danger mt-0.5">{line}</p>
              ))}
            </div>
          )}

          <div className="border-t border-border-default p-1">
            <button
              role="menuitem"
              onClick={() => { setOpen(false); navigate('settings') }}
              className="w-full h-8 flex items-center gap-2 px-2 rounded text-left text-label text-text-3 hover:text-text-1 hover:bg-bg-elevated focus-visible:outline-none focus-visible:bg-bg-elevated transition-colors duration-150 ease-quart"
            >
              <span className="w-[18px] flex items-center justify-center shrink-0" aria-hidden>
                <Plus size={13} />
              </span>
              New profile…
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
