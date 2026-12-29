'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { useDataStore } from '@/store/data'
import { useWriteGate } from '@/store/dataRoot'
import { ChevronDown, Check, Plus, Loader2 } from 'lucide-react'
import { clsx } from 'clsx'
import { applicationOfListing } from '@/lib/reportMatch'
import { Button, Tip } from '@/components/ui'
import type { AppStatus, ScoreEntry } from '@/types'

const STATUSES: AppStatus[] = [
  'Evaluated', 'Applied', 'Responded', 'Interview', 'Offer',
  'Rejected', 'Discarded', 'SKIP',
]

interface Props {
  company: string
  role: string
  // Optional: used when promoting to fill in score, tier, report link.
  scoreEntry?: ScoreEntry
  size?: 'sm' | 'md'
}

export function ApplyAction({ company, role, scoreEntry, size = 'md' }: Props) {
  const applications = useDataStore(s => s.applications)
  const promote = useDataStore(s => s.promoteToApplication)
  const setStatus = useDataStore(s => s.setApplicationStatus)
  const { canWrite, readOnlyTitle } = useWriteGate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reports = useDataStore(s => s.reports)
  const scoreHistory = useDataStore(s => s.scoreHistory)
  const existing = useMemo(
    () => applicationOfListing(applications, reports, { company, role, url: scoreEntry?.url, location: scoreEntry?.location }, scoreHistory),
    [applications, reports, scoreHistory, company, role, scoreEntry?.url, scoreEntry?.location],
  )

  if (!existing) {
    const handleApply = async () => {
      if (busy) return
      setBusy(true)
      setError(null)
      try {
        const result = await promote({
          company,
          role,
          // Score cell is written as `M8.3 E5.6` (scoring v2 §8.3).
          match: scoreEntry?.match ?? null,
          ease: scoreEntry?.ease ?? null,
          tier: scoreEntry?.tier ?? 'T4',
          url: scoreEntry?.url,
          location: scoreEntry?.location,
        })
        if (result && !result.ok) setError(result.error)
      } catch (e) {
        setError(e instanceof Error && e.message ? e.message : 'the tracker could not be written')
      } finally {
        setBusy(false)
      }
    }
    return (
      <WithError message={error && `Couldn’t add it: ${error}`}>
      <Button
        tone="tinted"
        size={size === 'sm' ? 'sm' : 'md'}
        icon={<Plus size={13} aria-hidden />}
        loading={busy}
        onClick={handleApply}
        disabled={!canWrite}
        title={readOnlyTitle}
      >
        Apply
      </Button>
      </WithError>
    )
  }

  return (
    <WithError message={error && `Status not changed: ${error}`}>
    <StatusDropdown
      current={existing.status}
      busy={busy}
      readOnlyTitle={readOnlyTitle}
      onChange={async (next) => {
        if (busy || next === existing.status) return
        setBusy(true)
        setError(null)
        try {
          const result = await setStatus(existing.company, existing.role, next)
          if (result && !result.ok) setError(result.error)
        } catch (e) {
          setError(e instanceof Error && e.message ? e.message : 'the tracker could not be written')
        } finally { setBusy(false) }
      }}
      size={size}
    />
    </WithError>
  )
}

/** The control, with why its last write failed under it. */
function WithError({ message, children }: { message: string | null; children: React.ReactNode }) {
  if (!message) return <>{children}</>
  return (
    <div className="flex flex-col items-start gap-1 min-w-0">
      {children}
      <p role="alert" className="text-label text-danger text-pretty">{message}</p>
    </div>
  )
}

/** The status picker. The Applying cards reuse it (quiet, board stages only). */
export function StatusDropdown({
  current, busy, onChange, size, readOnlyTitle, statuses = STATUSES, quiet = false, labelFor = statusLabel,
}: {
  current: AppStatus
  busy: boolean
  onChange: (s: AppStatus) => void
  size: 'xs' | 'sm' | 'md'
  /** Set in demo mode: the dropdown shows the status but can't change it. */
  readOnlyTitle?: string
  /** The statuses offered (default: every canonical status). */
  statuses?: readonly AppStatus[]
  /** Display label per status (default: sentence case, SKIP → "Skipped"). */
  labelFor?: (s: AppStatus) => string
  /** Ghost button instead of secondary, for dense cards. */
  quiet?: boolean
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDocMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    // Focus the current status, so the arrow keys start from it.
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')
    const at = items ? Array.from(items).findIndex(el => el.getAttribute('aria-checked') === 'true') : -1
    items?.[Math.max(0, at)]?.focus()
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])

  const close = () => { setOpen(false); triggerRef.current?.focus() }

  // Escape closes the menu only (not a sheet it sits in), and the arrow keys
  // walk the statuses.
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return }
    if (e.key === 'Tab') { setOpen(false); return }
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])
    const i = items.indexOf(document.activeElement as HTMLElement)
    let next = -1
    if (e.key === 'ArrowDown') next = (i + 1) % items.length
    else if (e.key === 'ArrowUp') next = (i - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    if (next < 0) return
    e.preventDefault()
    items[next]?.focus()
  }

  return (
    <div ref={ref} className="relative inline-flex" onKeyDown={open ? onMenuKey : undefined}>
      <Tip label={readOnlyTitle}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(o => !o)}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setOpen(true) } }}
        disabled={busy || !!readOnlyTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        className={clsx(
          'btn titlebar-no-drag', quiet ? 'btn-ghost' : 'btn-secondary',
          size === 'sm' && 'btn-sm', size === 'xs' && 'btn-xs',
        )}
      >
        {busy
          ? <Loader2 size={12} className="animate-spin shrink-0" aria-hidden />
          : <StatusDot status={current} />}
        {labelFor(current)}
        <ChevronDown
          size={12}
          className={clsx('shrink-0 text-text-4 transition-transform duration-150 ease-quart', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      </Tip>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Application status"
          className={clsx(
            // Drops from the trigger's corner it hangs from (§ 9 Motion).
            'absolute top-full mt-1 z-50 min-w-[180px] rounded-xl border border-border-default bg-bg-base shadow-menu p-1 animate-pop-in',
            quiet ? 'left-0 origin-top-left' : 'right-0 origin-top-right',
          )}
        >
          {statuses.map(s => (
            <button
              key={s}
              type="button"
              role="menuitemradio"
              aria-checked={s === current}
              tabIndex={-1}
              onClick={() => { onChange(s); close() }}
              className={clsx(
                'w-full h-8 flex items-center gap-2 px-2 rounded text-body text-left transition-colors duration-150 ease-quart',
                'focus-visible:outline-none focus-visible:bg-bg-elevated focus-visible:text-text-1',
                s === current
                  ? 'text-text-1 font-medium bg-bg-elevated'
                  : 'text-text-2 hover:bg-bg-elevated hover:text-text-1',
              )}
            >
              <StatusDot status={s} />
              <span className="flex-1 truncate">{labelFor(s)}</span>
              {s === current && <Check size={13} className="shrink-0 text-accent-text" aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// Display label — sentence case, matching <StatusChip> ("SKIP" reads as
// "Skipped"). The stored status value is unchanged.
function statusLabel(s: AppStatus): string {
  return s === 'SKIP' ? 'Skipped' : s
}

// Small lifecycle dot: semantic colour only where the state has one (Offer
// green, Interview amber, Rejected red); Applied / Responded carry the accent
// like <StatusChip>; everything else stays neutral.
function StatusDot({ status }: { status: AppStatus }) {
  return (
    <span
      className={clsx('inline-block w-1.5 h-1.5 rounded-full shrink-0', statusDotClass(status))}
      aria-hidden
    />
  )
}

function statusDotClass(s: AppStatus): string {
  switch (s) {
    case 'Offer':     return 'bg-success'
    case 'Interview': return 'bg-warning'
    case 'Rejected':  return 'bg-danger'
    case 'Applied':
    case 'Responded': return 'bg-accent'
    case 'Evaluated': return 'bg-text-3'
    default:          return 'bg-text-4'
  }
}
