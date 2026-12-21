'use client'

import { useState } from 'react'
import { ArrowLeftRight, Telescope } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/app'
import { useDataRootStore } from '@/store/dataRoot'
import { isDemo, ownDataAction } from '@/lib/dataRoot'
import { OrbitalLoader } from '@/components/ui/orbital-loader'
import { Tip } from '@/components/ui/tooltip'

// Persistent "Demo data · read-only" marker in the sidebar, in the slot the
// profile switcher uses (the demo has no profiles, so the two never show
// together). Same row anatomy as the switcher and the search field: a quiet
// nav-input surface, then one action — back to own data when it exists, or
// the "Set up my own search" wizard when it doesn't.
//
// Both rows keep their height in the icon rail (the label fades, the row
// clips to its icon), so the nav below never jumps while the sidebar folds.
export function DemoBadge({ expanded }: { expanded: boolean }) {
  const info = useDataRootStore(s => s.info)
  const busy = useDataRootStore(s => s.busy)
  const leaveDemo = useAppStore(s => s.leaveDemo)
  const startOwnSetup = useAppStore(s => s.startOwnSetup)
  const [failure, setFailure] = useState<string | null>(null)

  if (!isDemo(info)) return null

  const action = ownDataAction(info)
  const actionLabel = 'Use my own data'
  const actionHint = action === 'leave-demo'
    ? 'Switch back to your own data'
    : 'No own data yet: opens “Set up my own search”'
  const run = async () => {
    setFailure(null)
    if (action === 'setup') { await startOwnSetup(); return }
    const res = await leaveDemo()
    if (!res.ok) setFailure(res.message ?? 'Could not switch back to your own data. Try again, or restart starpath.')
  }
  const fade = cn('transition-opacity duration-150 ease-quart', expanded ? 'opacity-100' : 'opacity-0')

  return (
    <div className="pt-2 px-2 space-y-0.5" role="status" aria-label="Demo data, read-only">
      <Tip
        label={expanded ? 'Fictional demo data. Nothing here can be changed.' : 'Demo data · read-only'}
        side="right"
      >
        <div className="flex items-center gap-2 px-3 h-8 rounded bg-nav-input-bg border border-nav-input-border overflow-hidden whitespace-nowrap">
          <Telescope size={13} className="text-nav-accent shrink-0 -ml-px" aria-hidden />
          <span className={cn('flex-1 min-w-0 truncate text-label text-nav-text', fade)}>Demo data · read-only</span>
        </div>
      </Tip>
      <Tip label={expanded ? actionHint : `${actionLabel}: ${actionHint}`} side="right">
        <button
          onClick={() => void run()}
          disabled={busy}
          aria-label={actionLabel}
          className={cn(
            'w-full h-7 flex items-center gap-2 px-3 rounded overflow-hidden whitespace-nowrap text-label font-medium',
            'text-nav-muted transition-colors duration-150 ease-quart',
            '[&:not(:disabled)]:hover:text-nav-strong [&:not(:disabled)]:hover:bg-nav-hover-bg disabled:cursor-default',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-nav-accent/70',
          )}
        >
          {busy
            ? <OrbitalLoader size={13} rings={2} className="shrink-0" />
            : <ArrowLeftRight size={13} className="shrink-0" aria-hidden />}
          <span className={cn('truncate', fade)}>{actionLabel}</span>
        </button>
      </Tip>
      {failure && expanded && <p className="px-3 text-label text-danger text-pretty" role="alert">{failure}</p>}
    </div>
  )
}
