'use client'

import { AlertTriangle } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { useDataStore } from '@/store/data'
import { Button } from '@/components/ui'

// Some of the data files could not be read. The views show what did load, so
// this says what is missing instead of leaving them on "Loading…" or looking
// empty. Same strip as AuthBanner, which goes first when both apply.
export function DataErrorBanner() {
  const loadError = useDataStore(s => s.loadError)
  const loading = useDataStore(s => s.loading)
  const refresh = useDataStore(s => s.refresh)
  const authError = useAppStore(s => s.authError)

  if (!loadError || authError) return null

  return (
    <div
      role="alert"
      className="absolute top-1 left-4 right-4 z-20 h-8 flex items-center gap-2 pl-3 pr-1 rounded border border-warning/30 bg-warning/15 text-label text-warning-text animate-fade-in"
    >
      <AlertTriangle size={13} className="shrink-0" aria-hidden />
      <span className="flex-1 min-w-0 truncate" title={loadError}>{loadError}</span>
      <Button tone="primary" size="xs" onClick={() => void refresh()} loading={loading}>
        Try again
      </Button>
    </div>
  )
}
