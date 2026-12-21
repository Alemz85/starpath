'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { loadUsage, onUsageRecorded } from '@/lib/usageLog'
import {
  formatCost,
  sourceLabel,
  weeklyTotals,
  type UsageEntry,
  type UsageTotals,
} from '@/lib/usage'
import { formatTokens } from '@/lib/spawnFormat'
import { cn, formatDay } from '@/lib/utils'

const RECENT_ROWS = 40

/**
 * Settings › General › Token usage.
 *
 * What the Claude runs cost: a weekly total (this week and last, Monday on)
 * and every recent run with the tokens and cost the CLI reported when it
 * finished. The numbers come from the runs' own result events (see
 * lib/usage.ts), so showing them costs nothing at run time.
 *
 * Reads batch/logs/app-usage.tsv (the app's runs) and batch/logs/usage.tsv
 * (the batch runner's). Reloads when a spawn finishes and its row is written.
 */
export function UsageSection() {
  const [entries, setEntries] = useState<UsageEntry[] | null>(null)

  const load = useCallback(() => {
    loadUsage().then(setEntries).catch(() => setEntries([]))
  }, [])

  useEffect(() => {
    load()
    return onUsageRecorded(load)
  }, [load])

  const weeks = useMemo(() => weeklyTotals(entries ?? [], Date.now()), [entries])
  const recent = useMemo(() => (entries ?? []).slice(0, RECENT_ROWS), [entries])

  // Loading: the two figures and three rows at their real size, so the
  // section does not grow under the reader when the ledger arrives.
  if (entries === null) {
    return (
      <div className="mt-4" aria-busy="true" aria-label="Loading token usage">
        <div className="flex gap-12 pb-4">
          {[0, 1].map(i => (
            <div key={i} className="space-y-2">
              <div className="shimmer h-3 w-16 rounded" />
              <div className="shimmer h-7 w-20 rounded" />
              <div className="shimmer h-3 w-40 rounded" />
            </div>
          ))}
        </div>
        <div className="shimmer h-[104px] rounded-lg" />
      </div>
    )
  }
  if (entries.length === 0) {
    return <p className="mt-3 text-label text-text-3">No runs recorded yet.</p>
  }
  return (
    <div className="mt-4">
      <div className="flex items-stretch divide-x divide-border-default pb-4">
        <WeekFigure label="This week" totals={weeks.thisWeek} />
        <WeekFigure label="Last week" totals={weeks.lastWeek} />
      </div>
      <div className="rounded-lg border border-border-default/60 max-h-[220px] overflow-y-auto p-1.5" role="list" aria-label="Recent runs">
        {recent.map((e, i) => (
          <UsageRow key={`${e.at}-${e.label}-${i}`} entry={e} />
        ))}
      </div>
      <p className="mt-2 text-micro text-text-4 tabular-nums">
        {entries.length > recent.length
          ? `Latest ${recent.length} of ${entries.length.toLocaleString('en-GB')} runs recorded`
          : `${entries.length} run${entries.length === 1 ? '' : 's'} recorded`}
      </p>
    </div>
  )
}

function WeekFigure({ label, totals }: { label: string; totals: UsageTotals }) {
  return (
    <div className="px-6 first:pl-0 min-w-0 flex-1">
      <div className="text-label font-medium text-text-2">{label}</div>
      <div className="text-stat tabular-nums text-text-1 truncate">{totals.runs === 0 ? '—' : formatCost(totals.costUsd)}</div>
      <div className="text-label text-text-4 tabular-nums truncate">
        {totals.runs === 0
          ? 'No runs'
          : `${totals.runs} run${totals.runs === 1 ? '' : 's'} · ${formatTokens(totals.inputTokens)} in / ${formatTokens(totals.outputTokens)} out` +
            (totals.unpriced > 0 ? ` · ${totals.unpriced} without a cost` : '')}
      </div>
    </div>
  )
}

// The calendar day of a timestamp in local time, as the Y-M-D string
// formatDay reads.
function localDay(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// One run on one 32px line (DESIGN-meta § 6 Token usage): label, kind, day,
// tokens, cost. Numbers are right-aligned and tabular in fixed columns so
// they line up down the list; the exact time and the cache share ride on
// the tooltips.
function UsageRow({ entry }: { entry: UsageEntry }) {
  const when = new Date(entry.at)
  const failed = entry.status === 'failed'
  const tokens = `${formatTokens(entry.inputTokens)} in / ${formatTokens(entry.outputTokens)} out`
  const cached = entry.cachedShare > 0 ? `${Math.round(entry.cachedShare * 100)}% of the input was cached` : undefined
  return (
    <div role="listitem" className="flex items-center gap-3 h-8 px-2 rounded hover:bg-bg-elevated transition-colors duration-150">
      <span className="min-w-0 flex-1 truncate text-body font-medium text-text-1" title={entry.label}>{entry.label}</span>
      <span className={cn('shrink-0 text-label', failed ? 'text-danger' : 'text-text-3')}>
        {failed ? 'Failed' : sourceLabel(entry.source)}
      </span>
      <span className="shrink-0 w-[52px] text-right text-label text-text-3 tabular-nums" title={when.toLocaleString()}>
        {formatDay(localDay(entry.at))}
      </span>
      <span className="shrink-0 w-[124px] text-right text-label text-text-3 tabular-nums whitespace-nowrap" title={cached}>
        {tokens}
      </span>
      <span className="shrink-0 w-[56px] text-right text-body text-text-1 tabular-nums">{formatCost(entry.costUsd)}</span>
    </div>
  )
}
