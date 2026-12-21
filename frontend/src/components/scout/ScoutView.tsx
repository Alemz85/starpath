'use client'

import { useMemo } from 'react'
import { clsx } from 'clsx'
import { useAppStore } from '@/store/app'
import { useDataStore } from '@/store/data'
import { useNavStore } from '@/store/nav'
import { formatRelative } from '@/lib/utils'
import { buildTodaySummary, type TodaySummary } from '@/lib/todayCockpit'
import { buildFunnel } from '@/lib/trendsAnalytics'
import { DeadlineRow } from '@/components/shared/DeadlineRow'
import { ScoutingActionPanel } from '@/components/command-center/CommandCenter'
import { DailyBriefPanel } from '@/components/command-center/DailyBriefPanel'
import { Button, PageHeader, Panel } from '@/components/ui'
import { EmptyState } from '@/components/shared/EmptyState'

// Scout — the home surface. One overview card tells the whole story (how
// far the pipeline has travelled, what needs the user now), the scan actions
// sit directly under it, and the rest of the canvas is the deadline list.

export function ScoutView() {
  const repoPath = useAppStore(s => s.repoPath)
  const dailyBriefEnabled = useAppStore(s => s.features.dailyBriefPanel)
  const scoreHistory = useDataStore(s => s.scoreHistory)
  const applications = useDataStore(s => s.applications)
  const pipeline = useDataStore(s => s.pipeline)
  const scansThisMonth = useDataStore(s => s.scansThisMonth)
  const loaded = useDataStore(s => s.loaded)
  const refresh = useDataStore(s => s.refresh)
  const navigate = useNavStore(s => s.navigate)

  const summary = useMemo(() => buildTodaySummary(applications), [applications])
  const funnel = useMemo(() => buildFunnel(applications), [applications])
  const distinctCompanies = useMemo(
    () => new Set(scoreHistory.map(e => e.company).filter(Boolean)).size,
    [scoreHistory],
  )
  const lastScanDate = useMemo(
    () => (scoreHistory.length ? [...scoreHistory].sort((a, b) => b.date.localeCompare(a.date))[0]?.date ?? null : null),
    [scoreHistory],
  )

  const meta = loaded
    ? [
        lastScanDate ? `Last scan ${formatRelative(lastScanDate)}` : 'No scans yet',
        `${scansThisMonth} ${scansThisMonth === 1 ? 'scan' : 'scans'} this month`,
      ].join(' · ')
    : undefined

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <PageHeader title="Scout" meta={meta} />

      <div className="flex-1 min-h-0 flex flex-col gap-4 p-5 overflow-hidden" aria-busy={!loaded}>
        <OverviewCard
          loaded={loaded}
          evaluated={scoreHistory.length}
          companies={distinctCompanies}
          pending={pipeline.length}
          funnel={funnel}
          summary={summary}
        />

        <ScoutingActionPanel repoPath={repoPath} onPipelineDone={refresh} />

        <div className="flex-1 min-h-0 flex flex-col gap-3">
          {dailyBriefEnabled && <DailyBriefPanel className="shrink-0 max-h-[40%]" />}
          <DeadlinesPanel loaded={loaded} summary={summary} onOpenApplying={() => navigate('applying')} />
        </div>
      </div>
    </div>
  )
}

// ─── Overview ────────────────────────────────────────────────────────────────
//
// Left: the pipeline as a funnel, evaluated → sent → responded → interviewing
// → offers, each stage a figure over a bar scaled to the first stage so the
// drop-off reads at a glance. Stage colours follow the lifecycle semantics
// used everywhere else (violet in motion, amber interviewing, green offer).
// Right: the four figures that ask for the user's time today.

interface FunnelCounts { sent: number; responded: number; interview: number; offer: number; rejected: number }

// The application lifecycle, left to right. Each stage is a figure over its
// label, type only: the figure takes the lifecycle colour (accent in motion,
// amber interviewing, green offers, red rejections) only once the count is
// non-zero, and sits in text-1 otherwise. Evaluated roles are counted in the
// card's meta line, not here: this row is about applications.
const STAGES: Array<{ key: keyof FunnelCounts; label: string; tone: 'accent' | 'warning' | 'success' | 'danger' }> = [
  { key: 'sent',      label: 'Sent',       tone: 'accent' },
  { key: 'responded', label: 'Responded',  tone: 'accent' },
  { key: 'interview', label: 'Interviews', tone: 'warning' },
  { key: 'offer',     label: 'Offers',     tone: 'success' },
  { key: 'rejected',  label: 'Rejected',   tone: 'danger' },
]

const STAGE_FIGURE_CLASS: Record<(typeof STAGES)[number]['tone'], string> = {
  accent:  'text-accent-text',
  warning: 'text-warning-text',
  success: 'text-success',
  danger:  'text-danger',
}

function OverviewCard({ loaded, evaluated, companies, pending, funnel, summary }: {
  loaded: boolean
  evaluated: number
  companies: number
  pending: number
  funnel: FunnelCounts
  summary: TodaySummary
}) {
  const next = summary.deadlines[0]
  const nextLabel = next
    ? `Next ${next.daysLeft === 0 ? 'today' : next.daysLeft === 1 ? 'tomorrow' : `in ${next.daysLeft} days`}`
    : 'None upcoming'

  // Both halves share one inset (16px, § 5) and one label line, so "Applications"
  // and "Needs you" sit on the same baseline and the hairline between them runs
  // the full height of the card.
  return (
    <section aria-label="Where things stand" className="card galaxy-bg overflow-hidden shrink-0">
      <div className="flex items-baseline justify-between gap-4 px-4 pt-3 pb-2.5 border-b border-border-default/60">
        <h2 className="text-title text-text-1 shrink-0">Where things stand</h2>
        {loaded && (
          <span className="text-label text-text-3 tabular-nums truncate min-w-0">
            {evaluated} evaluated across {companies} {companies === 1 ? 'company' : 'companies'}
            {summary.urgent > 0 && (
              <>
                {' · '}
                <span className="text-danger font-medium">
                  {summary.urgent} {summary.urgent === 1 ? 'deadline closes' : 'deadlines close'} this week
                </span>
              </>
            )}
          </span>
        )}
      </div>

      <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(320px,1fr)] divide-x divide-border-default/60" aria-hidden={!loaded || undefined}>
        <div className="px-4 pt-3 pb-4 min-w-0 flex flex-col">
          <div className="label">Applications</div>
          {/* The figures and their read-out are one group, centred in the
              height the four "Needs you" rows give the card, so the left half
              never shows a band of empty card between them. */}
          <div className="flex-1 flex flex-col justify-center gap-4 pt-3">
            {!loaded ? (
              <>
                <div className="flex gap-6">
                  {STAGES.map(s => <div key={s.key} className="flex-1 h-[46px] shimmer rounded" />)}
                </div>
                <div className="h-4 w-64 shimmer rounded" />
              </>
            ) : (
              <>
                <ol className="flex items-start gap-6" aria-label="Application stages">
                  {STAGES.map((stage, i) => {
                    const value = funnel[stage.key] ?? 0
                    return (
                      <li
                        key={stage.key}
                        className={clsx(
                          'min-w-0 flex-1',
                          // Rejected is set apart from the path by a hairline.
                          i === STAGES.length - 1 && 'pl-6 border-l border-border-default/60',
                        )}
                      >
                        <div className={clsx('text-stat tabular-nums', value > 0 ? STAGE_FIGURE_CLASS[stage.tone] : 'text-text-1')}>{value}</div>
                        <div className="text-label text-text-3 mt-1.5 truncate">{stage.label}</div>
                      </li>
                    )
                  })}
                </ol>
                <p className="text-label text-text-3 text-pretty">
                  {evaluated === 0
                    ? 'Nothing evaluated yet. Run a scan, then filter the inbox into the Database.'
                    : funnel.sent === 0
                      ? `None of the ${evaluated} evaluated roles has been applied to yet.`
                      : <>
                          <span className="text-text-1 font-medium tabular-nums">{funnel.sent} of {evaluated}</span> evaluated roles became applications
                          {funnel.responded > 0 && <> · <span className="text-text-1 font-medium tabular-nums">{Math.round((funnel.responded / funnel.sent) * 100)}%</span> got a reply</>}
                        </>}
                </p>
              </>
            )}
          </div>
        </div>

        <div className="px-4 pt-3 pb-2 min-w-0">
          <div className="label">Needs you</div>
          <ul className="mt-1 divide-y divide-border-default/50">
            {!loaded ? (
              [0, 1, 2, 3].map(i => (
                <li key={i} className="h-10 flex items-center"><div className="h-6 w-full shimmer rounded" /></li>
              ))
            ) : (
              <>
                <AttentionRow
                  label="Listings to filter"
                  hint={pending > 0 ? 'Waiting since the last scan' : 'Inbox is clear'}
                  value={pending}
                  tone={pending > 0 ? 'accent' : 'default'}
                  dot={pending > 0}
                />
                <AttentionRow
                  label="Deadlines"
                  hint={nextLabel}
                  value={summary.deadlines.length}
                  tone={summary.urgent > 0 ? 'danger' : 'default'}
                  dot={summary.urgent > 0}
                />
                <AttentionRow
                  label="Waiting for a reply"
                  hint="Applications sent"
                  value={summary.awaitingResponse}
                />
                <AttentionRow
                  label="Waiting for next round"
                  hint="Interviews in progress"
                  value={summary.awaitingNextRound}
                />
              </>
            )}
          </ul>
        </div>
      </div>
    </section>
  )
}

const ATTENTION_TONE = {
  default: 'text-text-1',
  accent:  'text-accent-text',
  danger:  'text-danger',
} as const

// A read-out, not a link: the row has no hover and no focus stop. The figure
// column is right-aligned on every row, a dot slot is kept on each so an
// act-now dot never pushes its figure out of line, and a zero recedes to
// text-4 so the rows that do need something are the ones the eye finds.
function AttentionRow({ label, hint, value, tone = 'default', dot }: {
  label: string
  hint: string
  value: number
  tone?: keyof typeof ATTENTION_TONE
  dot?: boolean
}) {
  return (
    <li className="flex items-center gap-3 h-10">
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium text-text-1 leading-tight truncate">{label}</div>
        <div className="text-label text-text-4 leading-tight truncate">{hint}</div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <span className={clsx('text-page leading-none tabular-nums', value === 0 ? 'text-text-4' : ATTENTION_TONE[tone])}>{value}</span>
        <span
          className={clsx('w-1.5 h-1.5 rounded-full', dot ? (tone === 'danger' ? 'bg-danger' : 'bg-accent') : 'invisible')}
          aria-hidden
        />
      </div>
    </li>
  )
}

// ─── Deadlines ───────────────────────────────────────────────────────────────

function DeadlinesPanel({ loaded, summary, onOpenApplying }: {
  loaded: boolean
  summary: TodaySummary
  onOpenApplying: () => void
}) {
  const { deadlines, urgent } = summary
  const meta = !loaded || deadlines.length === 0
    ? undefined
    : `${deadlines.length} upcoming${urgent > 0 ? ` · ${urgent} this week` : ''}`
  // Content-sized: the panel is as tall as its rows (56px each) and scrolls
  // inside once they outgrow the page; empty, it keeps its frame and says one
  // sentence instead of owning the rest of the screen.
  return (
    <Panel title="Deadlines" meta={meta} flush className="min-h-0 flex flex-col overflow-hidden">
      <div className="min-h-0 overflow-y-auto" aria-busy={!loaded}>
        {!loaded ? (
          <ul aria-hidden>
            {[0, 1, 2].map(i => (
              <li key={i} className="h-14 px-4 flex items-center gap-3">
                <div className="w-8 h-8 shimmer rounded-full shrink-0" />
                <div className="flex-1 flex flex-col gap-1.5">
                  <div className="h-3 w-40 shimmer rounded" />
                  <div className="h-3 w-64 shimmer rounded" />
                </div>
              </li>
            ))}
          </ul>
        ) : deadlines.length === 0 ? (
          <EmptyState
            compact
            title="No upcoming deadlines"
            hint="Listings you move to Applying show their deadline here until you send them."
            action={<Button tone="secondary" size="sm" onClick={onOpenApplying}>Go to Applying</Button>}
            className="pt-2 pb-6"
          />
        ) : (
          <ul aria-label={`${deadlines.length} upcoming deadline${deadlines.length === 1 ? '' : 's'}`}>
            {deadlines.map((item, i) => (
              <li key={item.id} className={clsx(i > 0 && 'border-t border-border-default/60')}>
                <DeadlineRow item={item} onOpen={onOpenApplying} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}
