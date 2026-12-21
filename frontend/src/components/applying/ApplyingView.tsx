'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useAppStore } from '@/store/app'
import { useDataStore } from '@/store/data'
import { useNavStore } from '@/store/nav'
import { ArrowRight } from 'lucide-react'
import { RunningInScanFooter } from '@/components/command-center/CommandCenter'
import { ClosedApplicationsPanel } from './ClosedApplicationsPanel'
import { ApplicationCard } from './ApplicationCard'
import { CompanyLogo } from '@/components/shared/CompanyLogo'
import { EmptyState } from '@/components/shared/EmptyState'
import { ReportSlideOver } from '@/components/reports/ReportSlideOver'
import { orphanScoreEntry } from '@/components/reports/ReportsView'
import { Button, PageHeader, Stat, StatStrip } from '@/components/ui'
import { cn } from '@/lib/utils'
import {
  STATUS_GROUPS, boardLabel, boardMoveTarget, groupByStatus, inferredRejectionLabel, rejectionInfo,
  rejectionStageOptions, type RejectionInfo,
} from '@/lib/applyingBoard'
import { dateCue, listingDateKey } from '@/lib/listingDates'
import type { AppStatus, ApplicationEntry, ScoreEntry } from '@/types'

// Status hue for the column-header dot. Literal classes so Tailwind's JIT
// sees them; mirrors STATUS_TONE in components/ui/chip (lifecycle state).
const STATUS_FILL: Record<AppStatus, string> = {
  Evaluated: 'bg-text-3',
  Applied:   'bg-accent',
  Responded: 'bg-accent',
  Interview: 'bg-warning',
  Offer:     'bg-success',
  Rejected:  'bg-danger',
  Discarded: 'bg-text-4',
  SKIP:      'bg-text-4',
}

const norm = (s: string) => s.trim().toLowerCase()

/** Today as YYYY-MM-DD (local), the latest date a rejection may carry. */
function todayIso(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** A rejection being recorded (move) or corrected (edit). */
interface RejectionDraft {
  app: ApplicationEntry
  mode: 'move' | 'edit'
  /** The status it was rejected from ('' when unknown). */
  from: string
  date: string
  stage: string
}

export function ApplyingView() {
  const closedLaneEnabled = useAppStore(s => s.features.closedLane)
  const applications = useDataStore(s => s.applications)
  const scoreHistory = useDataStore(s => s.scoreHistory)
  const statusLog = useDataStore(s => s.statusLog)
  const listingDates = useDataStore(s => s.listingDates)
  const loaded = useDataStore(s => s.loaded)
  const setApplicationStatus = useDataStore(s => s.setApplicationStatus)
  const amendStatusEntry = useDataStore(s => s.amendStatusEntry)
  const navigate = useNavStore(s => s.navigate)

  // Track which card is currently being dragged so columns can highlight as
  // drop targets and so onDrop has the source info even if the dataTransfer
  // payload is missing (Electron's drag events occasionally drop the data).
  const [dragging, setDragging] = useState<{ company: string; role: string; from: AppStatus } | null>(null)
  // Pending discard — the styled confirm modal reads from this. `notSent`
  // marks one that came from dropping an Evaluated card on Rejected.
  const [pendingDiscard, setPendingDiscard] = useState<{ app: ApplicationEntry; notSent: boolean } | null>(null)
  // A rejection being recorded or corrected (the date + stage dialog).
  const [rejection, setRejection] = useState<RejectionDraft | null>(null)
  // The application whose report is open in the slide-over, in place.
  const [reportFor, setReportFor] = useState<ApplicationEntry | null>(null)

  // Each rejected card's date and stage, read once per log change.
  const rejections = useMemo(() => {
    const out = new Map<ApplicationEntry, RejectionInfo>()
    for (const a of applications) {
      const info = rejectionInfo(statusLog, a)
      if (info) out.set(a, info)
    }
    return out
  }, [applications, statusLog])

  // Bucket into the board columns: live stages sorted by deadline, Rejected
  // newest first. Pure logic lives in lib/applyingBoard (groupByStatus).
  const grouped = useMemo(
    () => groupByStatus(applications, new Date(), a => rejections.get(a)?.date ?? null),
    [applications, rejections],
  )

  // Discarded rows fall outside the board — collect them for the collapsed
  // "Closed" strip below it so they stay visible and reversible.
  const closedApps = useMemo(() => applications.filter(a => a.status === 'Discarded'), [applications])

  // Cards on the board, live stages only — drives the empty state and meta.
  const activeCount = STATUS_GROUPS.reduce((n, s) => n + (s === 'Rejected' ? 0 : grouped[s]?.length ?? 0), 0)
  const boardCount = activeCount + (grouped.Rejected?.length ?? 0)

  const totalApplied      = grouped.Applied.length
  const totalResponded    = grouped.Responded.length
  const totalInterviewing = grouped.Interview.length
  const totalOffers       = grouped.Offer.length
  const totalRejected     = grouped.Rejected.length

  // The report slide-over needs the listing's evaluation: the latest
  // score-history row for the company + role, else a blank entry.
  const reportEntry: ScoreEntry | null = useMemo(() => {
    if (!reportFor) return null
    const c = norm(reportFor.company)
    const r = norm(reportFor.role)
    const latest = scoreHistory
      .filter(e => norm(e.company) === c && norm(e.role) === r)
      .sort((a, b) => b.date.localeCompare(a.date))[0]
    return latest ?? orphanScoreEntry({ path: '', company: reportFor.company, role: reportFor.role, tier: '', url: '' })
  }, [reportFor, scoreHistory])

  // Every status change from the board goes through here. Rejected opens the
  // date + stage dialog first; an Evaluated card was never sent, so "rejecting"
  // it asks to discard it instead (boardMoveTarget). Anything else is written
  // straight away.
  const moveTo = (app: ApplicationEntry, requested: AppStatus) => {
    const to = boardMoveTarget(app.status, requested)
    if (to === app.status) return
    if (to === 'Discarded') {
      setPendingDiscard({ app, notSent: requested === 'Rejected' })
      return
    }
    if (to === 'Rejected') {
      setRejection({ app, mode: 'move', from: app.status, date: todayIso(), stage: '' })
      return
    }
    void setApplicationStatus(app.company, app.role, to)
  }

  const editRejection = (app: ApplicationEntry) => {
    const info = rejections.get(app)
    setRejection({
      app, mode: 'edit',
      from: info?.from ?? '',
      date: info?.date ?? todayIso(),
      stage: info?.stage ?? '',
    })
  }

  // Resolves to an error message, or null once saved.
  const saveRejection = async (draft: RejectionDraft): Promise<string | null> => {
    const { app } = draft
    const result = draft.mode === 'move'
      ? await setApplicationStatus(app.company, app.role, 'Rejected', { date: draft.date, stage: draft.stage || undefined })
      : await amendStatusEntry(app.company, app.role, 'Rejected', { date: draft.date, stage: draft.stage })
    if (!result) return 'Demo data is read-only'
    return result.ok ? null : result.error
  }

  const handleDropOnColumn = (target: AppStatus) => {
    if (!dragging) return
    const app = applications.find(a => a.company === dragging.company && a.role === dragging.role)
    setDragging(null)
    if (app) moveTo(app, target)
  }

  const confirmDiscard = () => {
    if (!pendingDiscard) return
    void setApplicationStatus(pendingDiscard.app.company, pendingDiscard.app.role, 'Discarded')
    setPendingDiscard(null)
  }

  // Restore a closed-out row back onto the board. Evaluated is the board's
  // entry column, so the card reappears in the first lane.
  const handleRestore = (app: ApplicationEntry) =>
    void setApplicationStatus(app.company, app.role, 'Evaluated')

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <PageHeader title="Applying" meta={loaded ? `${activeCount} active` : '…'} />

      <div className="flex-1 flex flex-col min-h-0 p-5 gap-4 overflow-hidden">
        {/* Where the applications stand: Sent → Responded → Interviewing →
            Offers, with Rejected set apart. Counts only; nothing to act on. */}
        {/* While loading, the same strip holds a shimmer where each figure
            goes, so nothing moves when the counts arrive. */}
        <StatStrip className="shrink-0">
          <Stat value={loaded ? totalApplied : <FigureSkeleton />}   label="Sent" />
          <Stat value={loaded ? totalResponded : <FigureSkeleton />} label="Responded" />
          <Stat
            value={loaded ? totalInterviewing : <FigureSkeleton />}
            label="Interviewing"
            tone={totalInterviewing > 0 ? 'warning' : 'default'}
          />
          <Stat
            value={loaded ? totalOffers : <FigureSkeleton />}
            label="Offers"
            tone={totalOffers > 0 ? 'success' : 'default'}
          />
          <Stat
            value={loaded ? totalRejected : <FigureSkeleton />}
            label="Rejected"
            tone={totalRejected > 0 ? 'danger' : 'default'}
          />
        </StatStrip>

        {/* Kanban — fills the remaining space; columns share the width and
            scroll internally. Below six 220px columns the board scrolls
            sideways: the scroll area then runs out to the window edges (the
            negative margin cancels the page padding), so a column slides
            under the edge instead of being clipped inside the page, and the
            scrollbar sits in its own 8px gutter under the wells. */}
        <div className="flex-1 min-h-[260px] overflow-x-auto overflow-y-hidden -mx-5 px-5 pb-2 -mb-2 scroll-px-5">
          {loaded && boardCount === 0 ? (
            <EmptyBoard onBrowse={() => navigate('database')} />
          ) : (
            <div className="flex gap-3 h-full" style={{ minWidth: STATUS_GROUPS.length * 232 - 12 }}>
              {STATUS_GROUPS.map(status => (
                <KanbanColumn
                  key={status}
                  status={status}
                  loading={!loaded}
                  items={grouped[status] ?? []}
                  dragging={dragging}
                  onDragStart={(app) => setDragging({ company: app.company, role: app.role, from: status })}
                  onDragEnd={() => setDragging(null)}
                  onDropOnColumn={() => handleDropOnColumn(status)}
                  renderCard={(app, isDragging) => (
                    <ApplicationCard
                      key={`${app.num}-${app.company}-${app.role}`}
                      app={app}
                      cue={status === 'Rejected' ? null : dateCue(app, listingDates[listingDateKey(app.company, app.role)])}
                      rejection={rejections.get(app) ?? null}
                      isDragging={isDragging}
                      onDragStart={() => setDragging({ company: app.company, role: app.role, from: status })}
                      onDragEnd={() => setDragging(null)}
                      onMove={(to) => moveTo(app, to)}
                      onEditRejection={() => editRejection(app)}
                      onRemove={() => setPendingDiscard({ app, notSent: false })}
                      onViewReport={() => setReportFor(app)}
                    />
                  )}
                />
              ))}
            </div>
          )}
        </div>

        {/* Discarded applications — a collapsed strip so they stay auditable
            and reversible without cluttering the board. Deactivatable
            (Settings › General › Features); they stay in the Database. */}
        {closedLaneEnabled && (
          <ClosedApplicationsPanel apps={closedApps} onRestore={handleRestore} />
        )}

        <RunningInScanFooter />
      </div>

      {pendingDiscard && (
        <DiscardConfirmModal
          app={pendingDiscard.app}
          notSent={pendingDiscard.notSent}
          onConfirm={confirmDiscard}
          onCancel={() => setPendingDiscard(null)}
        />
      )}

      {rejection && (
        <RejectionDialog
          draft={rejection}
          onSave={saveRejection}
          onClose={() => setRejection(null)}
        />
      )}

      {reportFor && reportEntry && (
        <ReportSlideOver
          company={reportFor.company}
          role={reportFor.role}
          scoreEntry={reportEntry}
          onClose={() => setReportFor(null)}
        />
      )}
    </div>
  )
}

// ─── Dialog focus ───────────────────────────────────────────────────────────
// The board's two dialogs follow § 7a Focus: focus moves in on open (to the
// element given, else the first field), Tab stays inside, Escape closes, and
// focus goes back to whatever opened the dialog when it closes.

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'

function useDialogFocus(
  panel: RefObject<HTMLElement | null>,
  onEscape: () => void,
  initial?: RefObject<HTMLElement | null>,
) {
  const escape = useRef(onEscape)
  escape.current = onEscape
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const first = initial?.current ?? panel.current?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        escape.current()
        return
      }
      if (e.key !== 'Tab' || !panel.current) return
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
      if (items.length === 0) return
      const head = items[0]
      const tail = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === head || !panel.current.contains(active))) {
        e.preventDefault()
        tail.focus()
      } else if (!e.shiftKey && (active === tail || !panel.current.contains(active))) {
        e.preventDefault()
        head.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (opener && opener.isConnected) opener.focus()
    }
    // Runs once per dialog: the refs are stable and onEscape is read live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}

// ─── Rejection dialog ───────────────────────────────────────────────────────
// Asks only for the date (today by default, past dates allowed). The stage is
// inferred from the status it was rejected from and shown; one-click chips
// refine it, stored as the log row's `stage`. In edit mode the same dialog
// corrects an already-recorded rejection (only the status log changes).

function RejectionDialog({ draft, onSave, onClose }: {
  draft: RejectionDraft
  onSave: (d: RejectionDraft) => Promise<string | null>
  onClose: () => void
}) {
  const [date, setDate] = useState(draft.date)
  const [stage, setStage] = useState(draft.stage)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const panel = useRef<HTMLFormElement>(null)
  useDialogFocus(panel, onClose)
  const today = todayIso()
  const options = useMemo(() => {
    const list = rejectionStageOptions(draft.from)
    // A stage set elsewhere (CLI, an older chip) stays pickable.
    return draft.stage && !list.includes(draft.stage) ? [draft.stage, ...list] : list
  }, [draft.from, draft.stage])
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today
  const unchanged = draft.mode === 'edit' && date === draft.date && stage === draft.stage

  const save = async () => {
    if (!dateOk || saving || unchanged) return
    setSaving(true)
    setError(null)
    const err = await onSave({ ...draft, date, stage })
    setSaving(false)
    if (err) setError(err)
    else onClose()
  }

  const inferred = draft.from
    ? `${inferredRejectionLabel(draft.from)} (from ${boardLabel(draft.from as AppStatus)})`
    : inferredRejectionLabel('')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/[0.32] animate-fade-in"
      onClick={onClose}
    >
      <form
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rejection-title"
        onClick={e => e.stopPropagation()}
        onSubmit={e => { e.preventDefault(); void save() }}
        className="w-[420px] rounded-xl bg-bg-base border border-border-default shadow-lift overflow-hidden animate-dialog-in"
      >
        <div className="px-5 pt-5 pb-4 space-y-4">
          <DialogIdentity
            id="rejection-title"
            app={draft.app}
            title={draft.mode === 'move' ? 'Mark as rejected' : 'Edit rejection'}
          />

          <label className="block">
            <span className="label block">Date</span>
            <input
              type="date"
              value={date}
              max={today}
              required
              onChange={e => setDate(e.target.value)}
              aria-invalid={!dateOk && date !== ''}
              aria-describedby={!dateOk && date !== '' ? 'rejection-date-error' : undefined}
              className="input mt-1 w-44"
            />
            {!dateOk && date !== '' && (
              <span id="rejection-date-error" className="block text-label text-danger mt-1">
                Pick today or an earlier day.
              </span>
            )}
          </label>

          <div>
            <span className="label block">Stage</span>
            <p className="text-body text-text-2 mt-1">{stage || inferred}</p>
            <div className="flex flex-wrap gap-1.5 mt-2" role="group" aria-label="Refine the stage">
              {options.map(o => (
                <button
                  key={o}
                  type="button"
                  aria-pressed={stage === o}
                  onClick={() => setStage(s => (s === o ? '' : o))}
                  className={cn(
                    'chip chip-md transition-colors duration-150 hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                    stage === o && 'chip-accent',
                  )}
                >
                  {o}
                </button>
              ))}
            </div>
            <p className="text-micro text-text-4 mt-2 text-pretty">
              Optional. With none picked, the stage is the one it was rejected from.
            </p>
          </div>

          {error && <p className="text-label text-danger" role="alert">{error}</p>}
        </div>
        <div className="px-5 py-3 flex items-center justify-end gap-2 border-t border-border-default">
          <Button tone="secondary" size="sm" onClick={onClose}>Cancel</Button>
          <Button
            tone="primary"
            size="sm"
            type="submit"
            loading={saving}
            disabled={!dateOk || unchanged}
            title={unchanged ? 'Nothing changed yet' : undefined}
          >
            {draft.mode === 'move' ? 'Mark rejected' : 'Save'}
          </Button>
        </div>
      </form>
    </div>
  )
}

// The logo, title and "Company — role" line both dialogs open with. The
// company and role truncate on one line with the full text on hover.
function DialogIdentity({ id, app, title }: { id: string; app: ApplicationEntry; title: string }) {
  return (
    <div className="flex items-start gap-3">
      <CompanyLogo company={app.company} size={32} className="shrink-0" />
      <div className="min-w-0 flex-1">
        <h3 id={id} className="text-title text-text-1 text-balance">{title}</h3>
        <p className="text-label text-text-3 mt-1 truncate" title={`${app.company} — ${app.role}`}>
          <span className="font-medium text-text-2">{app.company}</span> — {app.role}
        </p>
      </div>
    </div>
  )
}

// ─── Discard confirm modal ──────────────────────────────────────────────────
// A destructive confirmation: focus starts on Cancel, so Enter or Escape on
// open never removes anything; Remove is one Tab away.

function DiscardConfirmModal({ app, notSent, onConfirm, onCancel }: {
  app: ApplicationEntry
  /** Opened by moving an Evaluated card to Rejected. */
  notSent: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useDialogFocus(panel, onCancel, cancel)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/[0.32] animate-fade-in"
      onClick={onCancel}
    >
      <div
        ref={panel}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="discard-title"
        aria-describedby="discard-desc"
        onClick={e => e.stopPropagation()}
        className="w-[400px] rounded-xl bg-bg-base border border-border-default shadow-lift overflow-hidden animate-dialog-in"
      >
        <div className="px-5 pt-5 pb-4">
          <DialogIdentity id="discard-title" app={app} title="Remove from Applying?" />
          <p id="discard-desc" className="text-label text-text-3 mt-3 text-pretty">
            {notSent && <>It was never sent, so it can&apos;t be rejected. </>}
            It&apos;s marked Discarded and leaves the board. Nothing is deleted, so you can bring it back any time.
          </p>
        </div>
        <div className="px-5 py-3 flex items-center justify-end gap-2 border-t border-border-default">
          <Button ref={cancel} tone="secondary" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button tone="danger" size="sm" onClick={onConfirm}>
            Remove
          </Button>
        </div>
      </div>
    </div>
  )
}

// ─── Empty board ─────────────────────────────────────────────────────────────

// Shown when no application sits on the board. Replaces the row of empty
// columns (which reads as broken) with how rows get here: the Apply action on
// Database rows and report sheets.
function EmptyBoard({ onBrowse }: { onBrowse: () => void }) {
  return (
    <div className="h-full flex items-center justify-center">
      <EmptyState
        title="No applications yet"
        hint="Apply to a listing from the Database or a report and it lands here, ready to move from To apply to Offer."
        action={
          <Button tone="primary" onClick={onBrowse} trailing={<ArrowRight size={14} aria-hidden />}>
            Browse the Database
          </Button>
        }
      />
    </div>
  )
}

// ─── Kanban ─────────────────────────────────────────────────────────────────

interface ColumnProps {
  status: AppStatus
  items: ApplicationEntry[]
  /** The data hasn't arrived: hold a card's place with a shimmer. */
  loading?: boolean
  dragging: { company: string; role: string; from: AppStatus } | null
  onDragStart: (a: ApplicationEntry) => void
  onDragEnd: () => void
  onDropOnColumn: () => void
  renderCard: (a: ApplicationEntry, isDragging: boolean) => ReactNode
}

function KanbanColumn({ status, items, loading, dragging, onDropOnColumn, renderCard }: ColumnProps) {
  const [hover, setHover] = useState(false)
  // Drop is meaningful only when something's being dragged AND it isn't
  // already in this column.
  const isDropTarget = dragging != null && dragging.from !== status
  const over = isDropTarget && hover
  return (
    <section
      onDragOver={(e) => {
        if (!dragging) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (!hover) setHover(true)
      }}
      onDragLeave={(e) => {
        // Leaving for a child (a card) is not leaving the column.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setHover(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setHover(false)
        onDropOnColumn()
      }}
      aria-label={`${boardLabel(status)}: ${items.length}`}
      className={cn(
        'rounded-lg bg-bg-panel/50 border border-border-default/60 flex flex-col flex-1 min-w-[220px] overflow-hidden h-full transition-colors duration-150',
        over && 'border-accent/60 bg-accent/[0.04]',
      )}
    >
      <header className="flex items-center gap-2 px-3 h-9 border-b border-border-default/60 shrink-0">
        <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', STATUS_FILL[status])} aria-hidden />
        <h2 className="text-label font-medium text-text-2 truncate">{boardLabel(status)}</h2>
        {!loading && <span className="text-label text-text-4 tabular-nums">{items.length}</span>}
      </header>
      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {loading ? (
          <CardSkeleton />
        ) : items.length === 0 ? (
          // A plain well says it is empty in one quiet line; the line's box
          // turns into the drop zone while a card is dragged over, at the
          // same size, so nothing moves.
          <div className={cn(
            'rounded border border-dashed py-5 text-center transition-colors duration-150',
            over ? 'border-accent/40 bg-accent/[0.05]' : 'border-transparent',
          )}>
            <p className={cn('text-label', over ? 'text-accent-text' : 'text-text-4')}>
              {over ? 'Drop here' : 'Nothing here'}
            </p>
          </div>
        ) : (
          items.map(app => renderCard(
            app,
            dragging?.company === app.company && dragging?.role === app.role,
          ))
        )}
      </div>
    </section>
  )
}

// A card's place while the board loads: logo, two lines, the score row and
// the footer, at the real card's height.
function CardSkeleton() {
  return (
    <div className="card p-2.5" aria-hidden>
      <div className="flex items-start gap-2">
        <div className="w-6 h-6 rounded-full shimmer shrink-0 mt-0.5" />
        <div className="flex-1 space-y-1.5 pt-0.5">
          <div className="h-3.5 w-2/3 rounded shimmer" />
          <div className="h-3 w-1/2 rounded shimmer" />
        </div>
      </div>
      <div className="h-3.5 w-3/5 rounded shimmer mt-3" />
      <div className="h-6 w-full rounded shimmer mt-2.5" />
    </div>
  )
}

/** A figure's place in the stat strip while the counts load. */
function FigureSkeleton() {
  return <span className="inline-block align-middle h-6 w-8 rounded shimmer" aria-label="Loading" />
}
