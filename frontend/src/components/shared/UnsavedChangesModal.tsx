'use client'

import { useEffect, useId, useRef } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui'

// Shared "Unsaved changes" modal used in two places:
//
//   1. SettingsView's intra-view sub-tab switch (General ↔ Identity ↔
//      Roles ↔ Portals) when the active sub-tab has dirty form state.
//   2. AppShell's cross-view nav guard — when the user is on Settings
//      with unsaved edits and clicks any other primary tab in the Sidebar.
//
// Behavior is intentionally identical across both surfaces so the user
// learns one prompt: cancel (stay), discard (drop edits), or save and
// switch. Focus opens on "Save and switch", so Enter saves; Esc cancels.
// Discard is never focused on open and has no key of its own, so a stray
// Enter can't drop the user's work. Tab stays inside the dialog and focus
// returns to whatever had it when the dialog closes.

export function UnsavedChangesModal({
  targetLabel,
  saving,
  onSave,
  onDiscard,
  onCancel,
}: {
  /** Label of the destination tab/view, shown inline in the prompt copy. */
  targetLabel: string
  saving: boolean
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const bodyId = useId()

  // Focus in on mount, back out on unmount.
  useEffect(() => {
    const prev = document.activeElement
    saveRef.current?.focus()
    return () => {
      if (prev instanceof HTMLElement && prev.isConnected) prev.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (!saving) onCancel()
        return
      }
      if (e.key !== 'Tab') return
      const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
      if (items.length === 0) { e.preventDefault(); return }
      const first = items[0]
      const last = items[items.length - 1]
      const inside = panelRef.current?.contains(document.activeElement)
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel, saving])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-scrim/[0.32] animate-fade-in"
      onMouseDown={e => { if (e.target === e.currentTarget && !saving) onCancel() }}
    >
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className="w-[420px] max-w-full rounded-xl bg-bg-base border border-border-default shadow-lift overflow-hidden animate-dialog-in"
      >
        <div className="px-5 pt-4 pb-4">
          <h2 id={titleId} className="text-title text-text-1 flex items-center gap-2">
            <AlertTriangle size={15} className="text-warning-text shrink-0" aria-hidden />
            Unsaved changes
          </h2>
          <p id={bodyId} className="text-body text-text-3 mt-1.5 text-pretty">
            You have edits on this tab. Save them before switching to <span className="font-medium text-text-2">{targetLabel}</span>, or discard them.
          </p>
        </div>
        <div className="px-5 py-3 flex items-center gap-2 border-t border-border-default">
          <Button tone="ghost" size="sm" onClick={onDiscard} disabled={saving} className="mr-auto -ml-2.5">
            Discard
          </Button>
          <Button tone="secondary" size="sm" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button ref={saveRef} tone="primary" size="sm" onClick={onSave} loading={saving}>
            Save and switch
          </Button>
        </div>
      </div>
    </div>
  )
}
