'use client'

import { useMemo, type ReactNode } from 'react'
import { CalendarClock, CalendarPlus, ExternalLink, MessageSquareText, Pencil, Radar, ScrollText, UserCheck, X } from 'lucide-react'
import { useWriteGate } from '@/store/dataRoot'
import { useDataStore } from '@/store/data'
import { ipc } from '@/lib/ipc'
import { CompanyLogo } from '@/components/shared/CompanyLogo'
import { FilesStrip } from '@/components/shared/FilesStrip'
import { StatusDropdown } from '@/components/shared/ApplyAction'
import { MatchEase } from '@/components/shared/MatchEase'
import { Button, ScoreNumber, StatusChip, Tip, openOnControlClick, useContextMenu, type ContextMenuItemInput } from '@/components/ui'
import { cn, formatAge, formatDay } from '@/lib/utils'
import { parseScoreCell } from '@/lib/scoreBands'
import { boardLabel, stagesFor, type RejectionInfo } from '@/lib/applyingBoard'
import type { DateCue, DateCueKind } from '@/lib/listingDates'
import { metaFor, referralLabel } from '@/lib/appMeta'
import type { AppStatus, ApplicationEntry, ScoreEntry } from '@/types'

// Which date a card's cue shows, by icon: closes, posted, first scanned.
const CUE_ICON: Record<DateCueKind, typeof CalendarClock> = {
  deadline: CalendarClock,
  posted:   CalendarPlus,
  scanned:  Radar,
}

const norm = (s: string) => s.trim().toLowerCase()

/** The listing's posting URL: the latest score-history row for the company
 *  and role (an application row carries no URL of its own). */
function listingUrl(scoreHistory: ScoreEntry[], company: string, role: string): string | null {
  const c = norm(company)
  const r = norm(role)
  const latest = scoreHistory
    .filter(e => norm(e.company) === c && norm(e.role) === r && !!e.url)
    .sort((a, b) => b.date.localeCompare(a.date))[0]
  return latest?.url && /^https?:\/\//i.test(latest.url) ? latest.url : null
}

/** "14 Sep", with the year only when it isn't this year. Kept as an alias of
 *  `formatDay` (lib/utils) for older imports; new code calls that directly. */
export const shortDate = (iso: string): string => formatDay(iso)

// A control that shows only while the card is hovered or holds focus keeps its
// slot (opacity, never display) and stays in the Tab order. `.btn:disabled`
// sets its own opacity, which would pin a demo-disabled control on screen, so
// the disabled state is hidden and revealed by the same rule.
const REVEAL =
  'opacity-0 disabled:opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 ' +
  'group-hover:disabled:opacity-50 group-focus-within:disabled:opacity-50 transition-opacity duration-150'

/**
 * One application as the Applying board shows it: logo, company and role,
 * Match · Ease, the date cue, the rejection line, and a footer with the stage,
 * files and report.
 *
 * The board passes every handler. Anywhere else (a chat card) leaves the
 * board-only ones out: no drag, no remove, no rejection edit, and the stage
 * reads as a chip instead of a dropdown when `onMove` is absent.
 */
export function ApplicationCard({
  app, cue, rejection, isDragging = false, onDragStart, onDragEnd, onMove, onEditRejection, onRemove, onViewReport,
  footer, className,
}: {
  app: ApplicationEntry
  cue: DateCue | null
  rejection: RejectionInfo | null
  isDragging?: boolean
  onDragStart?: () => void
  onDragEnd?: () => void
  onMove?: (to: AppStatus) => void
  onEditRejection?: () => void
  onRemove?: () => void
  onViewReport?: () => void
  /** Extra row under the card's footer (chat actions). */
  footer?: ReactNode
  className?: string
}) {
  // Demo mode: the card reads normally, but every action that writes (stage,
  // drag, remove, edit rejection) is disabled.
  const { canWrite, readOnlyTitle } = useWriteGate()
  const score = useMemo(() => parseScoreCell(app.score), [app.score])
  const draggable = canWrite && !!onDragStart
  const url = useDataStore(s => listingUrl(s.scoreHistory, app.company, app.role))
  const meta = useDataStore(s => metaFor(s.appMeta, app))
  const referral = referralLabel(meta?.referral)
  const noteCount = meta?.notes.length ?? 0

  // Secondary click: the card's own actions as a menu. Open actions first,
  // then the stage moves the dropdown offers (Rejected goes through the same
  // date dialog), then Remove last. Actions the card wasn't given (a chat
  // card has no board handlers) are left out; the demo's read-only gate
  // disables the writes and says why.
  const menu = useContextMenu()
  const menuItems = (): ContextMenuItemInput[] => {
    const writeTitle = canWrite ? undefined : readOnlyTitle ?? undefined
    const moves = onMove ? stagesFor(app.status).filter(s => s !== app.status && s !== 'Rejected') : []
    return [
      !!onViewReport && { label: 'Open report', icon: ScrollText, onSelect: onViewReport },
      url != null && { label: 'Open listing', icon: ExternalLink, onSelect: () => ipc.openExternal(url) },
      'separator',
      ...moves.map(s => ({ label: `Move to ${boardLabel(s)}`, onSelect: () => onMove?.(s), disabled: !canWrite, title: writeTitle })),
      'separator',
      !!onEditRejection && !!rejection && { label: 'Edit rejection…', icon: Pencil, onSelect: onEditRejection, disabled: !canWrite, title: writeTitle },
      !!onMove && app.status !== 'Evaluated' && app.status !== 'Rejected' && {
        label: 'Mark rejected…', icon: X, onSelect: () => onMove('Rejected'), disabled: !canWrite, title: writeTitle,
      },
      !!onRemove && { label: 'Remove from Applying…', icon: X, tone: 'danger' as const, onSelect: onRemove, disabled: !canWrite, title: writeTitle },
    ]
  }

  return (
    <div
      draggable={draggable}
      onDragStart={onDragStart && ((e) => {
        // Native drag needs *some* dataTransfer payload to fire drop events
        // reliably across platforms — Electron on macOS otherwise silently
        // ignores the drop. The actual move target comes from React state.
        e.dataTransfer.effectAllowed = 'move'
        try { e.dataTransfer.setData('text/plain', `${app.company}|${app.role}`) } catch { /* noop */ }
        onDragStart()
      })}
      onDragEnd={onDragEnd}
      onContextMenu={(e) => menu.open(e, menuItems())}
      onClick={(e) => { openOnControlClick(e, menu.open, menuItems()) }}
      className={cn(
        'card group relative p-2.5 transition-colors duration-150 hover:border-border-strong',
        draggable && 'cursor-grab active:cursor-grabbing',
        isDragging && 'opacity-40',
        className,
      )}
    >
      {/* Remove — top-right, shown on hover or focus (Tab reaches it).
          Confirms before marking the row Discarded so the card can't
          disappear by accident. */}
      {onRemove && (
        <Button
          tone="ghost"
          size="xs"
          iconOnly
          onClick={(e) => { e.stopPropagation(); onRemove() }}
          onPointerDown={(e) => e.stopPropagation()}
          disabled={!canWrite}
          title={readOnlyTitle ?? `Remove ${app.company} from Applying…`}
          aria-label={`Remove ${app.company} from Applying`}
          icon={<X size={13} aria-hidden />}
          className={cn('absolute top-1.5 right-1.5 hover:text-danger', REVEAL)}
        />
      )}
      <div className={cn('flex items-start gap-2', onRemove && 'pr-6')}>
        <CompanyLogo company={app.company} size={24} className="shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium text-text-1 truncate leading-tight" title={app.company}>
            {app.company}
          </div>
          <div className="text-label text-text-3 truncate mt-0.5" title={app.role}>{app.role}</div>
        </div>
      </div>

      <div className="flex items-center justify-between mt-2 gap-2 min-h-5 min-w-0">
        {score && 'legacy' in score
          ? <ScoreNumber value={score.legacy} size="sm" />
          : <MatchEase match={score?.match ?? null} ease={score?.ease ?? null} size="sm" decimals={1} className="min-w-0 overflow-hidden" />}
        {cue && <DateCueLabel cue={cue} emphasize={app.status === 'Evaluated'} />}
      </div>

      {rejection && (
        <div className="flex items-center gap-1 mt-1.5 min-w-0">
          <p className="text-label text-text-3 truncate flex-1 min-w-0" title={rejection.date ? `Rejected on ${formatDay(rejection.date)} · ${rejection.label}` : `Rejected, date not recorded · ${rejection.label}`}>
            {rejection.date ? formatDay(rejection.date) : 'No date'} · {rejection.label}
          </p>
          {onEditRejection && (
            <Button
              tone="ghost"
              size="xs"
              iconOnly
              onClick={(e) => { e.stopPropagation(); onEditRejection() }}
              onPointerDown={(e) => e.stopPropagation()}
              disabled={!canWrite}
              title={readOnlyTitle ?? 'Edit the rejection date or stage…'}
              aria-label="Edit the rejection date or stage"
              icon={<Pencil size={12} aria-hidden />}
              className="shrink-0"
            />
          )}
        </div>
      )}

      <div className="flex items-center gap-1 mt-2 -mb-0.5 -ml-2">
        {onMove ? (
          <StatusDropdown
            current={app.status}
            busy={false}
            onChange={onMove}
            size="xs"
            quiet
            statuses={stagesFor(app.status)}
            labelFor={boardLabel}
            readOnlyTitle={readOnlyTitle}
          />
        ) : (
          <StatusChip status={app.status} className="ml-2" />
        )}
        <span className="flex-1" />
        {referral && (
          <Tip label={referral}>
            <span className="inline-flex items-center justify-center h-6 px-0.5 text-accent-text" role="img" aria-label={referral}>
              <UserCheck size={13} aria-hidden />
            </span>
          </Tip>
        )}
        {noteCount > 0 && (
          <Tip label={`${noteCount} note${noteCount === 1 ? '' : 's'} in the report's Context tab`}>
            <span
              className="inline-flex items-center gap-0.5 h-6 px-0.5 text-label text-text-3 tabular-nums"
              role="img"
              aria-label={`${noteCount} note${noteCount === 1 ? '' : 's'}`}
            >
              <MessageSquareText size={12} aria-hidden />
              {noteCount}
            </span>
          </Tip>
        )}
        <FilesStrip company={app.company} role={app.role} size="sm" />
        {onViewReport && (
          // Drawn like the files beside it (a 24px tinted square: something
          // there to open), so the trailing controls read as one row.
          <Button
            tone="tinted"
            size="xs"
            iconOnly
            onClick={(e) => { e.stopPropagation(); onViewReport() }}
            onPointerDown={(e) => e.stopPropagation()}
            title="Open the report"
            aria-label={`Open the report for ${app.company}`}
            icon={<ScrollText size={12} aria-hidden />}
          />
        )}
      </div>

      {footer}
      {menu.element}
    </div>
  )
}

// The card's one date: a small icon says which (closes / posted / first
// scanned), the label says how far in the app's one compact form
// (`formatAge`: "3d", "8w", "3mo", "in 3d", no "ago"), the tooltip says the
// rest. Only a deadline within a week takes a colour, and only on a card not
// yet sent.
function DateCueLabel({ cue, emphasize }: { cue: DateCue; emphasize: boolean }) {
  const Icon = CUE_ICON[cue.kind]
  return (
    <Tip label={cue.title}>
      <span
        className={cn(
          'inline-flex items-center gap-1 text-label tabular-nums shrink-0 whitespace-nowrap',
          cue.soon && emphasize ? 'text-warning-text' : 'text-text-3',
        )}
        role="img"
        aria-label={cue.title}
      >
        <Icon size={12} className="shrink-0" aria-hidden />
        {formatAge(`${cue.date}T00:00:00`)}
      </span>
    </Tip>
  )
}
