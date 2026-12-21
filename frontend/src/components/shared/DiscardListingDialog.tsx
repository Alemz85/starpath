'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useDataStore } from '@/store/data'
import { livenessKey } from '@/lib/scanHistory'
import { Button } from '@/components/ui'
import { CompanyLogo } from './CompanyLogo'

// Discard is for good, so it asks first (Hide is the reversible one and does
// not). Same dialog shape as the Applying board's "Remove from Applying?".
// `useDiscardListing()` gives a view `request(company, role)` plus the dialog
// element to mount; Database rows, the row popover and Reports rows share it.

interface Target { company: string; role: string }

export function useDiscardListing() {
  const [target, setTarget] = useState<Target | null>(null)
  const request = useCallback((company: string, role: string) => setTarget({ company, role }), [])
  const element = target ? (
    <DiscardListingDialog
      target={target}
      onCancel={() => setTarget(null)}
      onConfirm={() => {
        const t = target
        setTarget(null)
        void useDataStore.getState().discardListing(t.company, t.role)
      }}
    />
  ) : null
  return { request, element }
}

function DiscardListingDialog({ target, onConfirm, onCancel }: {
  target: Target
  onConfirm: () => void
  onCancel: () => void
}) {
  // Is it a tracked application still open? Then the dialog says the status moves too.
  const status = useDataStore(s => s.applications.find(a => livenessKey(a.company, a.role) === livenessKey(target.company, target.role))?.status)
  const movesStatus = status != null && status !== 'Rejected' && status !== 'Discarded' && status !== 'SKIP'

  // A destructive confirmation focuses Cancel (DESIGN-meta § 7a), so Enter on
  // its own never discards; focus goes back to what had it (the row) on close.
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    cancelRef.current?.focus({ preventScroll: true })
    return () => { if (prev?.isConnected && prev !== document.body) prev.focus({ preventScroll: true }) }
  }, [])

  // Esc cancels (this layer only); Tab stays inside the dialog; click outside
  // to dismiss.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onCancel(); return }
      if (e.key !== 'Tab') return
      const els = [...(panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
      if (els.length === 0) return
      const i = els.indexOf(document.activeElement as HTMLElement)
      e.preventDefault()
      els[(i + (e.shiftKey ? -1 : 1) + els.length) % els.length]?.focus()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/[0.32] animate-fade-in"
      onClick={onCancel}
    >
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="discard-listing-title"
        aria-describedby="discard-listing-desc"
        onClick={e => e.stopPropagation()}
        className="w-[400px] rounded-xl bg-bg-base border border-border-default shadow-lift overflow-hidden animate-dialog-in"
      >
        <div className="px-5 pt-5 pb-4">
          <div className="flex items-start gap-3">
            <CompanyLogo company={target.company} size={32} className="shrink-0" />
            <div className="min-w-0 flex-1">
              <h3 id="discard-listing-title" className="text-title text-text-1 text-balance">Discard this listing?</h3>
              <p className="text-label text-text-3 mt-1 truncate" title={`${target.company} — ${target.role}`}>
                <span className="font-medium text-text-2">{target.company}</span> — {target.role}
              </p>
            </div>
          </div>
          <p id="discard-listing-desc" className="text-label text-text-3 mt-3 text-pretty">
            It leaves the Database and Reports for good, and the app has no undo.
            {movesStatus && <> Its application ({status}) moves to Discarded.</>}
            {' '}To only tidy it out of view, use Hide instead.
          </p>
        </div>
        <div className="px-5 py-3 flex items-center justify-end gap-2 border-t border-border-default">
          <Button ref={cancelRef} tone="secondary" size="sm" onClick={onCancel}>Cancel</Button>
          <Button tone="danger" size="sm" onClick={onConfirm}>Discard</Button>
        </div>
      </div>
    </div>
  )
}
