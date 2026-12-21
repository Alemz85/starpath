'use client'

import type { ReactNode } from 'react'
import { Globe } from 'lucide-react'
import { canonicalizeArchetype } from '@/lib/archetype'
import { CompanyLogo } from '@/components/shared/CompanyLogo'
import { MatchEase } from '@/components/shared/MatchEase'
import { Panel } from '@/components/ui'
import { EmptyState } from '@/components/shared/EmptyState'
import { cn } from '@/lib/utils'
import { buildTopBy, locationFlag, primaryPlace, type RankAxis, type TopRow } from '@/lib/trendsAnalytics'
import type { ScoreEntry } from '@/types'

export type TopListKind = 'companies' | 'locations' | 'archetypes'

/** The three top lists Trends leads with, each ranked on one named axis
 *  (Match or Ease, never both folded). Chat's `starpath:top` card reads the
 *  same definitions, so the two never disagree. */
export const TOP_LIST_DEFS: Record<TopListKind, {
  title: string
  key: (e: ScoreEntry) => string
  rankBy: RankAxis
  icon?: (label: string) => ReactNode
}> = {
  companies: {
    title: 'Top companies by Ease',
    key: e => e.company,
    rankBy: 'ease',
    icon: label => <CompanyLogo company={label} size={20} className="shrink-0" />,
  },
  locations: {
    title: 'Top locations by Match',
    key: e => primaryPlace(e.location),
    rankBy: 'match',
    icon: label => (
      <span className="w-5 shrink-0 flex items-center justify-center text-section leading-none" aria-hidden>
        {locationFlag(label) ?? <Globe size={13} className="text-text-4" />}
      </span>
    ),
  },
  archetypes: {
    title: 'Top archetypes by Ease',
    key: e => canonicalizeArchetype(e.archetype),
    rankBy: 'ease',
  },
}

export function buildTopList(rows: ScoreEntry[], kind: TopListKind, limit: number): TopRow[] {
  const def = TOP_LIST_DEFS[kind]
  return buildTopBy(rows, def.key, def.rankBy, limit)
}

// Every top list has the same anatomy: optional leading icon, label, the
// Match · Ease pair (both shown, whichever axis ranks), and the listing count,
// under a column-header row whose captions sit right-aligned over their
// numbers. The rows are a read-out, not links: no hover, no tab stop.

// Match, the dot, Ease as three grid columns: Match hugs the dot from the
// left, Ease from the right, so each caption shares its inner edge with the
// numbers under it in every row.
const SCORE_COLS = 'grid grid-cols-[34px_auto_34px] justify-items-end [&>*:last-child]:justify-self-start items-baseline gap-1.5'

export function TopListCard({
  title, items, icon, action, className,
}: {
  title: string
  /** Optional heading action (chat's "Open Trends"). */
  action?: ReactNode
  items: TopRow[]
  icon?: (label: string) => ReactNode
  className?: string
}) {
  return (
    <Panel title={title} action={action} className={className}>
      {items.length === 0 ? (
        <EmptyState compact title="Nothing to rank yet" hint="This list fills in as listings in the range get scored." />
      ) : (
        <>
          <div className="h-5 flex items-center gap-2.5 text-micro text-text-4" aria-hidden>
            <span className="flex-1" />
            <span className={SCORE_COLS}>
              <span>Match</span><span className="invisible">·</span><span>Ease</span>
            </span>
            <span className="w-6 text-right" title="Scored listings">n</span>
          </div>
          <ul className="divide-y divide-border-default/70">
            {items.map(({ label, count, avgMatch, avgEase }) => (
              <li key={label} className="h-9 flex items-center gap-2.5 min-w-0">
                {icon?.(label)}
                <span className="flex-1 min-w-0 text-body text-text-1 truncate" title={label}>{label}</span>
                <MatchEase match={avgMatch} ease={avgEase} size="sm" bare className={cn(SCORE_COLS, 'shrink-0')} />
                <span
                  className="w-6 shrink-0 text-right text-label tabular-nums text-text-4"
                  title={`${count} scored listing${count === 1 ? '' : 's'}`}
                >
                  {count}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  )
}
