'use client'

import { ArrowRight } from 'lucide-react'
import { CompanyLogo } from '@/components/shared/CompanyLogo'
import { Button, Chip, type ChipTone } from '@/components/ui'
import type { DeadlineItem } from '@/lib/todayCockpit'
import { formatDay } from '@/lib/utils'

function severityTone(sev: DeadlineItem['severity']): ChipTone {
  switch (sev) {
    case 'critical': return 'danger'
    case 'high':     return 'warning'
    case 'medium':   return 'accent'
    default:         return 'neutral'
  }
}

function countdown(days: number): string {
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  return `In ${days} days`
}

const FULL_DATE = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

// The parsed local-midnight Date back to "YYYY-MM-DD" for formatDay.
function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** One upcoming deadline: logo, company and role, the date, a countdown chip
 *  coloured by urgency, and an Open action (Scout's Deadlines panel, chat). */
export function DeadlineRow({ item, onOpen }: { item: DeadlineItem; onOpen: () => void }) {
  return (
    <div className="group flex items-center gap-3 h-14 px-4 transition-colors duration-150 hover:bg-bg-elevated">
      <CompanyLogo company={item.company} size={32} className="shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-text-1 leading-tight truncate" title={item.company}>{item.company}</p>
        <p className="text-label text-text-3 truncate mt-0.5" title={item.role}>{item.role}</p>
      </div>
      <div className="shrink-0 flex items-center gap-2.5">
        <span className="text-label text-text-2 tabular-nums" title={FULL_DATE.format(item.date)}>{formatDay(isoDay(item.date))}</span>
        {/* Fixed width so the dates line up down the list whatever the countdown says. */}
        <span className="w-[84px] flex justify-end">
          <Chip tone={severityTone(item.severity)} size="sm">{countdown(item.daysLeft)}</Chip>
        </span>
      </div>
      <Button
        tone="ghost"
        size="sm"
        onClick={onOpen}
        aria-label={`Open ${item.company} — ${item.role} in Applying`}
        trailing={<ArrowRight size={12} aria-hidden />}
        className="shrink-0"
      >
        Open
      </Button>
    </div>
  )
}
