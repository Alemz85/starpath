'use client'

import { AlertTriangle, X } from 'lucide-react'
import { useAppStore } from '@/store/app'
import { Button } from '@/components/ui'

// Global, dismissible notice whenever the Claude session is dead — detected
// at launch (expired/lost token) or at runtime when a `claude -p` run 401s
// mid-scan. Without it an expired token reads as a generic "× error" in the
// activity panel with no way to recover; here the fix is one click.
//
// It sits in the 40px clearance above every view's title row (the strip the
// macOS traffic lights need on the sidebar side, empty on this side), so it
// appears without pushing the title bar off the sidebar's line. AppShell's
// <main> is its positioning parent.
export function AuthBanner() {
  const authError = useAppStore(s => s.authError)
  const reloginInProgress = useAppStore(s => s.reloginInProgress)
  const relogin = useAppStore(s => s.relogin)
  const clearAuthError = useAppStore(s => s.clearAuthError)

  if (!authError) return null

  const message = reloginInProgress
    ? 'Finish signing in in your browser. This notice clears itself once you are back.'
    : authError === 'logged-out'
      ? 'You’re signed out of Claude. Sign in to run scans and evaluations.'
      : 'Your Claude session expired. Sign in again to keep running scans and evaluations.'

  return (
    <div
      role="alert"
      className="absolute top-1 left-4 right-4 z-20 h-8 flex items-center gap-2 pl-3 pr-1 rounded border border-warning/30 bg-warning/15 text-label text-warning-text animate-fade-in"
    >
      <AlertTriangle size={13} className="shrink-0" aria-hidden />
      <span className="flex-1 min-w-0 truncate" title={message}>{message}</span>

      {/* The label stays while it waits: the spinner takes the icon slot. */}
      <Button
        tone="primary"
        size="xs"
        onClick={() => relogin()}
        loading={reloginInProgress}
      >
        Sign in
      </Button>

      <Button
        tone="ghost"
        size="xs"
        iconOnly
        icon={<X size={13} aria-hidden />}
        onClick={clearAuthError}
        aria-label="Dismiss"
        tipSide="bottom"
        className="text-warning-text [&:not(:disabled)]:hover:bg-warning/20 [&:not(:disabled)]:hover:text-text-1"
      />
    </div>
  )
}
