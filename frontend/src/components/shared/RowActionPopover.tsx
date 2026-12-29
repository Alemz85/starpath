'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import { ipc } from '@/lib/ipc'
import { useDataStore } from '@/store/data'
import { useWriteGate } from '@/store/dataRoot'
import { livenessOf } from '@/lib/databaseRows'
import { resolveReport } from '@/lib/reportMatch'
import { reportPrompt, reportSpawnId } from '@/lib/reportSpawn'
import { perListingSpawnId } from '@/lib/listingSpawn'
import { useSpawnsStore } from '@/store/spawns'
import { ApplyAction } from './ApplyAction'
import { CompanyLogo } from './CompanyLogo'
import { FileText, ExternalLink, Sparkles, GraduationCap, X, FileOutput, EyeOff, Eye, Trash2 } from 'lucide-react'
import { MatchEase } from '@/components/shared/MatchEase'
import { VerdictChip } from '@/components/shared/EligibilityChip'
import { blockedReason, isBlocked, verdictOf } from '@/lib/scoreBands'
import { clsx } from 'clsx'
import { Button, Chip, Tip, type ChipTone } from '@/components/ui'
import type { ScoreEntry } from '@/types'

const POPOVER_WIDTH = 280
const TAILOR_MODE = 'modes/pdf.md'
const PREP_MODE = 'modes/interview-prep.md'

// Liveness → chip tone. Liveness is process state, so it may carry the
// semantic hues (live = green, going stale = amber, closed = muted).
// A listing no recent scan saw gets no chip: it is a filter, not a status.
const LIVENESS_CHIP: Partial<Record<'active' | 'stale' | 'closed', { tone: ChipTone; label: string }>> = {
  active: { tone: 'success', label: 'Active' },
  closed: { tone: 'muted',   label: 'Closed' },
}

interface Props {
  entry: ScoreEntry
  anchor: { x: number; y: number }
  onClose: () => void
  onViewReport: () => void
  /** Ask to discard the listing (the caller shows the confirm dialog). */
  onDiscard: () => void
}

export function RowActionPopover({ entry, anchor, onClose, onViewReport, onDiscard }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  // Demo mode: reading (view report, open listing) stays; every action that
  // spawns work or writes a tracker is shown disabled with the reason.
  const { canWrite, readOnlyTitle } = useWriteGate()

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return }
      // A menu: the arrows walk its items (disabled ones too, so their reason
      // can be read), Home and End jump to the ends.
      const el = ref.current
      if (!el || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const items = [...el.querySelectorAll<HTMLElement>('[data-menu-item]')]
      if (items.length === 0) return
      e.preventDefault()
      const at = items.indexOf(document.activeElement as HTMLElement)
      const next = e.key === 'Home' ? 0
        : e.key === 'End' ? items.length - 1
        : e.key === 'ArrowDown' ? (at + 1) % items.length
        : (at <= 0 ? items.length - 1 : at - 1)
      items[next]?.focus()
    }
    // Defer attaching the click handler so the same click that opened the
    // popover doesn't immediately close it.
    const t = window.setTimeout(() => {
      document.addEventListener('mousedown', onDocMouseDown)
    }, 0)
    document.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  // Focus moves into the menu (its first item) and goes back to whatever had
  // it, the row, when the menu closes. A layout effect, so a dialog the menu
  // opens on its way out (Discard…) can take focus after the row has it back.
  useLayoutEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLElement>('[data-menu-item]')?.focus({ preventScroll: true })
    return () => { if (prev?.isConnected) prev.focus({ preventScroll: true }) }
  }, [])

  // Position: anchor is the click coord. Clamp so the popover stays within
  // the viewport. Prefer below the click; flip up if not enough room.
  const vw = typeof window !== 'undefined' ? window.innerWidth  : 1440
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900
  const estHeight = 320
  const left = Math.min(Math.max(8, anchor.x - POPOVER_WIDTH / 2), vw - POPOVER_WIDTH - 8)
  const flipUp = anchor.y + estHeight + 12 > vh
  const top  = flipUp
    ? Math.max(8, anchor.y - estHeight - 12)
    : anchor.y + 12
  // Grow from the point that was clicked: its x inside the popover, and the
  // edge nearest the pointer.
  const originX = Math.min(Math.max(anchor.x - left, 16), POPOVER_WIDTH - 16)

  const url = entry.url && /^https?:\/\//i.test(entry.url) ? entry.url : null
  // Resolve liveness through the SAME helper the table row uses (livenessOf),
  // which defaults to 'active' for listings absent from the scan-history map.
  // Reading the map directly used to return `undefined` for any listing whose
  // score-history role didn't string-match a scanned title (every manually-added
  // listing, e.g. one added via "+ Add listing"), and `undefined !== 'active'`
  // flipped Generate Report to the disabled "expired" state — even though the
  // table showed the very same row as active. Going through livenessOf makes the
  // popover and the table structurally unable to disagree.
  const liveness = useDataStore(s => livenessOf(entry, s.liveness))
  // Does a report file already exist for this entry? If so, hide the
  // Generate-report option — re-running it would just rewrite what's there.
  // Same resolver as the report panel (lib/reportMatch): tracker link, then
  // the file-name rule, so "… (Lyon)" finds "… Lyon.md".
  const hasReport = useDataStore(s =>
    resolveReport(s.reports, entry, [...s.scouting, ...s.applications]) != null,
  )

  // This listing's own report run, if one is going (other listings' runs don't matter).
  const reportRunning = useSpawnsStore(s => s.spawns[reportSpawnId(entry)]?.status === 'running')

  // The same for its Tailor CV and Prep runs.
  const tailoring = useSpawnsStore(s => s.spawns[perListingSpawnId(TAILOR_MODE, entry)]?.status === 'running')
  const prepping  = useSpawnsStore(s => s.spawns[perListingSpawnId(PREP_MODE, entry)]?.status === 'running')

  const live = liveness ? LIVENESS_CHIP[liveness] : undefined
  const isHidden = useDataStore(s => s.hidden.covers(entry))

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`${entry.company} — ${entry.role}`}
      className="fixed z-50 rounded-xl border border-border-default bg-bg-base shadow-menu animate-pop-in"
      style={{ left, top, width: POPOVER_WIDTH, transformOrigin: `${originX}px ${flipUp ? '100%' : '0'}` }}
    >
      {/* Header */}
      <div className="flex items-start gap-2.5 px-3 pt-3 pb-2.5 border-b border-border-default">
        <CompanyLogo company={entry.company} size={28} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-cell font-semibold text-text-1 truncate" title={entry.company}>{entry.company}</div>
          <div className="text-label text-text-3 truncate" title={entry.role}>{entry.role}</div>
          {/* Wraps instead of squeezing: MatchEase never shrinks, so a fixed
              width let the liveness chip sit on top of the Ease number. */}
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-1.5">
            <VerdictChip verdict={verdictOf(entry)} />
            <MatchEase match={entry.match} ease={entry.ease} size="sm" blockedReason={isBlocked(entry) ? blockedReason(entry) : null} className="min-w-0 max-w-full" />
            {live && <Chip tone={live.tone}>{live.label}</Chip>}
          </div>
        </div>
        <Button
          tone="ghost"
          size="xs"
          iconOnly
          onClick={onClose}
          className="shrink-0 -mt-1 -mr-1"
          aria-label="Close"
          icon={<X size={13} aria-hidden />}
        />
      </div>

      {/* Apply + URL row — primary actions live here, side by side, so
          opening the listing's source page is one click away from Apply. */}
      <div className="px-3 py-2.5 border-b border-border-default flex items-center gap-2">
        <ApplyAction company={entry.company} role={entry.role} scoreEntry={entry} size="sm" />
        {url && (
          <Button
            tone="secondary"
            size="sm"
            icon={<ExternalLink size={13} aria-hidden />}
            onClick={() => { ipc.openExternal(url); onClose() }}
            title="Open job posting"
          >
            Open listing
          </Button>
        )}
      </div>

      {/* Action list */}
      <div className="p-1">
        <Item
          icon={FileText}
          label="View full report"
          onClick={() => { onViewReport(); onClose() }}
        />
        {/* Generate Report — only when (a) the listing isn't closed (not seen
            lately is not expired) AND (b) no report already exists. Once a report is on disk, the
            "View full report" item above covers it; re-running would
            just rewrite the same file. */}
        {!hasReport && liveness !== 'closed' && (reportRunning ? (
          <ItemDisabled icon={FileOutput} label="Generating report…" tooltip="This listing’s report is being written; follow it in Activity" />
        ) : canWrite ? (
          <Item
            icon={FileOutput}
            label="Generate report"
            onClick={() => { spawnReport(entry); onClose() }}
          />
        ) : (
          <ItemDisabled icon={FileOutput} label="Generate report" tooltip={readOnlyTitle ?? ''} />
        ))}
        {!hasReport && liveness === 'closed' && (
          <ItemDisabled
            icon={FileOutput}
            label="Generate report"
            tooltip="The listing has expired, so there is nothing to evaluate"
            note="Expired"
          />
        )}
        {canWrite ? (
          <>
            {tailoring ? (
              <ItemDisabled icon={Sparkles} label="Tailoring CV…" tooltip="This listing’s CV is being tailored; follow it in Activity" />
            ) : (
              <Item
                icon={Sparkles}
                label="Tailor CV"
                onClick={() => { spawnPerListing('Tailor CV', TAILOR_MODE, entry, 'tailorCv'); onClose() }}
              />
            )}
            {prepping ? (
              <ItemDisabled icon={GraduationCap} label="Prepping application…" tooltip="This listing’s prep is running; follow it in Activity" />
            ) : (
              <Item
                icon={GraduationCap}
                label="Prep application"
                onClick={() => { spawnPerListing('Prep Application', PREP_MODE, entry, 'interviewPrep'); onClose() }}
              />
            )}
            <div className="my-1 mx-1 border-t border-border-default" role="separator" />
            {/* Hide only declutters (Show hidden brings it back); Discard is
                for good and asks first. */}
            <Item
              icon={isHidden ? Eye : EyeOff}
              label={isHidden ? 'Unhide' : 'Hide'}
              onClick={async () => {
                const store = useDataStore.getState()
                await (isHidden ? store.unhideListing : store.hideListing)(entry.company, entry.role, entry)
                onClose()
              }}
            />
            <Item
              icon={Trash2}
              label="Discard…"
              tone="muted"
              onClick={() => { onDiscard(); onClose() }}
            />
          </>
        ) : (
          <>
            <ItemDisabled icon={Sparkles} label="Tailor CV" tooltip={readOnlyTitle ?? ''} />
            <ItemDisabled icon={GraduationCap} label="Prep application" tooltip={readOnlyTitle ?? ''} />
            <div className="my-1 mx-1 border-t border-border-default" role="separator" />
            <ItemDisabled icon={isHidden ? Eye : EyeOff} label={isHidden ? 'Unhide' : 'Hide'} tooltip={readOnlyTitle ?? ''} />
            <ItemDisabled icon={Trash2} label="Discard…" tooltip={readOnlyTitle ?? ''} />
          </>
        )}
      </div>
    </div>
  )
}

function Item({
  icon: Icon, label, onClick, tone = 'default',
}: {
  icon: React.ElementType
  label: string
  onClick: () => void
  tone?: 'default' | 'muted'
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-menu-item
      onClick={onClick}
      className={clsx(
        'group w-full h-8 flex items-center gap-2.5 px-2 rounded text-body text-left transition-colors duration-150',
        'focus-visible:outline-none',
        tone === 'muted'
          ? 'text-text-3 hover:text-danger hover:bg-danger/5 focus-visible:text-danger focus-visible:bg-danger/5'
          : 'text-text-2 hover:bg-bg-elevated hover:text-text-1 focus-visible:bg-bg-elevated focus-visible:text-text-1',
      )}
    >
      <Icon
        size={14}
        className={clsx('shrink-0', tone === 'muted' ? 'text-current' : 'text-text-3 group-hover:text-text-2 group-focus-visible:text-text-2')}
        aria-hidden
      />
      <span className="truncate">{label}</span>
    </button>
  )
}

// A blocked action keeps its place: still focusable (so the reason can be
// read from the keyboard too), announced as disabled, the reason in its
// tooltip. `note` is for a state worth seeing without hovering.
function ItemDisabled({
  icon: Icon, label, tooltip, note,
}: {
  icon: React.ElementType
  label: string
  tooltip: string
  note?: string
}) {
  return (
    <Tip label={tooltip} side="right">
      <button
        type="button"
        role="menuitem"
        data-menu-item
        aria-disabled="true"
        onClick={e => e.preventDefault()}
        className="w-full h-8 flex items-center gap-2.5 px-2 rounded text-body text-left text-text-4 cursor-default select-none focus-visible:outline-none focus-visible:bg-bg-elevated"
      >
        <Icon size={14} className="shrink-0 text-text-4" aria-hidden />
        <span className="truncate">{label}</span>
        {note && <span className="ml-auto text-label text-text-4 shrink-0">{note}</span>}
      </button>
    </Tip>
  )
}

export function spawnPerListing(
  label: string,
  modeFile: string,
  entry: ScoreEntry,
  category: 'tailorCv' | 'draftApp' | 'interviewPrep',
) {
  // Lazy imports avoid circular deps with the spawn + app stores. The
  // category looks up the user's per-feature model preference at the
  // moment of click, so a Settings change is picked up immediately.
  Promise.all([import('@/store/spawns'), import('@/store/app')]).then(
    ([{ useSpawnsStore, claudeArgs }, { useAppStore }]) => {
      // One spawn per listing and job, like reports: tailoring for one listing
      // never blocks the next one.
      const id = perListingSpawnId(modeFile, entry)
      const { spawns, start, clear } = useSpawnsStore.getState()
      if (spawns[id]?.status === 'running') return
      if (spawns[id]) clear(id)
      const mode = modeFile.replace(/^modes\//, '').replace(/\.md$/, '')
      const slash = `/career-ops ${mode} for ${entry.company} — ${entry.role}`
      const model = useAppStore.getState().models[category]
      start(id, `${label}: ${entry.company}`, 'claude', claudeArgs(slash, model, 'apply-flow'))
    },
  )
}

function spawnReport(entry: ScoreEntry) {
  Promise.all([import('@/store/spawns'), import('@/store/app')]).then(
    ([{ useSpawnsStore, claudeArgs }, { useAppStore }]) => {
      // One spawn per listing (lib/reportSpawn): other listings' reports keep
      // running; only this listing's own run blocks a second click.
      const id = reportSpawnId(entry)
      const { spawns, start, clear } = useSpawnsStore.getState()
      if (spawns[id]?.status === 'running') return
      if (spawns[id]) clear(id)
      const model = useAppStore.getState().models.generateReport
      start(id, `Generate Report: ${entry.company} — ${entry.role}`, 'claude', claudeArgs(reportPrompt(entry), model, 'report'))
    },
  )
}
