'use client'

import { useCallback, useRef, useState } from 'react'
import { useDataStore, type PostingRef } from '@/store/data'
import { applicationOfListing } from '@/lib/reportMatch'
import { Button, useDialogFocus } from '@/components/ui'
import { CompanyLogo } from './CompanyLogo'

// Discard is for good, so it asks first (Hide is the reversible one and does
// not). Same dialog shape as the Applying board's "Remove from Applying?".
// `useDiscardListing()` gives a view `request(company, role, posting)` plus the dialog
// element to mount; Database rows, the row popover and Reports rows share it.

interface Target extends PostingRef { company: string; role: string }

export function useDiscardListing() {
  const [target, setTarget] = useState<Target | null>(null)
  const [error, setError] = useState<string | null>(null)
  const request = useCallback((company: string, role: string, posting?: PostingRef) =>
    { setError(null); setTarget({ company, role, url: posting?.url, date: posting?.date }) }, [])
  const element = target ? (
    <DiscardListingDialog
      target={target}
      onCancel={() => setTarget(null)}
      error={error}
      onConfirm={async () => {
        // Closes once it worked; a refused write keeps it open with the reason.
        setError(null)
        const failure = await useDataStore.getState().discardListing(target.company, target.role, target)
          .catch((e: unknown) => (e instanceof Error && e.message ? e.message : 'the files could not be written'))
        if (failure) setError(failure)
        else setTarget(null)
      }}
    />
  ) : null
  return { request, element }
}

function DiscardListingDialog({ target, error, onConfirm, onCancel }: {
  target: Target
  error: string | null
  onConfirm: () => void
  onCancel: () => void
}) {
  // Is it a tracked application still open? Then the dialog says the status moves too.
  const status = useDataStore(s => applicationOfListing(s.applications, s.reports, target, s.scoreHistory)?.status)
  const movesStatus = status != null && status !== 'Rejected' && status !== 'Discarded' && status !== 'SKIP'

  // A destructive confirmation focuses Cancel (DESIGN-meta § 7a), so Enter on
  // its own never discards. The shared hook also traps Tab, lets Escape close
  // this layer only and puts focus back on what opened the dialog.
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useDialogFocus(panelRef, onCancel, cancelRef)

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
          {error && <p role="alert" className="text-label text-danger mt-3 text-pretty">Not discarded: {error}</p>}
        </div>
        <div className="px-5 py-3 flex items-center justify-end gap-2 border-t border-border-default">
          <Button ref={cancelRef} tone="secondary" size="sm" onClick={onCancel}>Cancel</Button>
          <Button tone="danger" size="sm" onClick={onConfirm}>Discard</Button>
        </div>
      </div>
    </div>
  )
}
