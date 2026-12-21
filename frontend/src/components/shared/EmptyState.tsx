import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface EmptyStateProps {
  title: string
  hint?: string
  /** One way forward (a Button), under the copy. */
  action?: ReactNode
  /** For an empty block inside a card or panel: no glyph, tighter, the frame
   *  around it stays. The full form is for a view with nothing in it yet. */
  compact?: boolean
  className?: string
}

// The one empty state. Full: the constellation glyph, a title, one sentence
// and at most one action, for a view that has no data yet. Compact: the same
// words without the glyph, for an empty block inside a card.
// A filter that returns nothing keeps a plain one-line message instead, so a
// routine search miss is not dressed up as an event.
export function EmptyState({ title, hint, action, compact, className }: EmptyStateProps) {
  return (
    <div className={cn(
      'flex flex-col items-center justify-center text-center',
      compact ? 'gap-2.5 py-6' : 'gap-4 py-10',
      className,
    )}>
      {!compact && <ConstellationGlyph />}
      <div className="space-y-1">
        <p className={cn(compact ? 'text-body font-medium' : 'text-section', 'text-text-1')}>{title}</p>
        {hint && <p className="text-label text-text-3 max-w-[44ch] mx-auto text-pretty">{hint}</p>}
      </div>
      {action}
    </div>
  )
}

function ConstellationGlyph() {
  return (
    <svg
      viewBox="0 0 110 70"
      width="110"
      height="70"
      fill="none"
      strokeLinecap="round"
      aria-hidden
    >
      {/* Faint connecting lines — drawn first so circles overlay on top */}
      <path
        d="M14 56 L36 22 M36 22 L62 42 M62 42 L94 16 M36 22 L48 6"
        stroke="currentColor"
        strokeWidth="0.6"
        className="text-accent/30"
      />
      {/* Stars: alternating sizes for natural rhythm */}
      <circle cx="14" cy="56" r="1.6" fill="currentColor" className="text-accent/50" />
      <circle cx="36" cy="22" r="2.4" fill="currentColor" className="text-accent/80" />
      <circle cx="62" cy="42" r="1.7" fill="currentColor" className="text-accent/55" />
      <circle cx="94" cy="16" r="2.4" fill="currentColor" className="text-accent/80" />
      <circle cx="48" cy="6"  r="1.2" fill="currentColor" className="text-accent/40" />
      {/* Two lone background twinkles for ambient depth */}
      <circle cx="78" cy="58" r="0.9" fill="currentColor" className="text-accent/30" />
      <circle cx="22" cy="14" r="0.9" fill="currentColor" className="text-accent/30" />
    </svg>
  )
}
