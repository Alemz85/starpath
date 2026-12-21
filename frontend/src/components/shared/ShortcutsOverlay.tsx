'use client'

import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { useNavStore } from '@/store/nav'
import { onAppCommand } from '@/lib/appCommands'
import {
  reduceChord,
  shortcutGroups,
  IDLE_CHORD,
  type ChordState,
  type ShortcutRow,
} from '@/lib/shortcuts'

// Don't hijack keys while the user is typing — into a form field, a
// contenteditable surface, or the ⌘K palette input (which holds focus while
// open, so the `g` chord is naturally inert there).
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

/**
 * App-wide keyboard layer: GitHub/Linear-style `g`+letter navigation chords
 * (see lib/shortcuts) plus a `?` cheatsheet. Mounted once in AppShell next to
 * <CmdK />. The chord matching itself is the pure reduceChord state machine; we
 * just hold the leader state in a ref and translate results into navigation.
 */
export function ShortcutsOverlay() {
  const navigate = useNavStore(s => s.navigate)
  const [open, setOpen] = useState(false)
  const chord = useRef<ChordState>(IDLE_CHORD)
  const panelRef = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const titleId = useId()

  // Focus moves onto the panel while it is open (it has no controls of its
  // own) and back to where it was when it closes.
  useEffect(() => {
    if (open) {
      const el = document.activeElement
      returnFocus.current = el instanceof HTMLElement && el !== document.body ? el : null
      panelRef.current?.focus({ preventScroll: true })
      return
    }
    const el = returnFocus.current
    returnFocus.current = null
    if (el?.isConnected) el.focus({ preventScroll: true })
  }, [open])

  // Help › Keyboard Shortcuts (⌘/) in the menu bar.
  useEffect(() => onAppCommand('shortcuts', () => setOpen(o => !o)), [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Leave modifier combos (⌘K, ⌘C, …) and typing untouched. Shift is
      // allowed through because `?` is Shift+/ and chords may be shifted.
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (isTypingTarget(e.target)) return

      // `?` toggles the cheatsheet from anywhere, and cancels a pending chord.
      if (e.key === '?') {
        e.preventDefault()
        chord.current = IDLE_CHORD
        setOpen(o => !o)
        return
      }

      // While the panel is open it owns the keyboard: Esc closes, Tab stays
      // put (nothing in it to tab to), nothing else.
      if (open) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); setOpen(false) }
        if (e.key === 'Tab') e.preventDefault()
        return
      }

      const result = reduceChord(chord.current, e.key, Date.now())
      switch (result.type) {
        case 'leader':
        case 'reset':
          chord.current = result.next
          break
        case 'navigate':
          chord.current = result.next
          e.preventDefault()
          navigate(result.view)
          break
        case 'ignore':
          break
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [navigate, open])

  if (!open) return null

  // Opened by a key, so it appears at once (DESIGN-meta § 9). The body
  // scrolls when the window is shorter than the list.
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-scrim/[0.32]"
      onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false) }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="w-[460px] max-w-full max-h-full flex flex-col rounded-xl bg-bg-base border border-border-default shadow-lift overflow-hidden focus:outline-none focus-visible:outline-none"
      >
        <div className="shrink-0 px-5 pt-4 pb-3 border-b border-border-default">
          <h2 id={titleId} className="text-title text-text-1">Keyboard shortcuts</h2>
          <p className="text-label text-text-3 mt-1">
            Jump anywhere without the mouse. Press <Kbd>?</Kbd> any time to open this.
          </p>
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-2">
          {shortcutGroups().map(group => (
            <div key={group.heading} className="py-2">
              <div className="label mb-1">{group.heading}</div>
              <div className="flex flex-col">
                {group.rows.map(row => (
                  <div key={row.label} className="flex items-center justify-between gap-4 h-8">
                    <span className="text-body text-text-2 min-w-0 truncate" title={row.label}>{row.label}</span>
                    <KeyHint row={row} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// A single key chip — the shared `.kbd` class, same as the ⌘K palette's Esc hint.
function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="kbd">{children}</kbd>
}

// Renders a row's key hint: chips joined by a faint "then" (sequential chord)
// or "+" (modifier combo), or a lone chip for single keys.
function KeyHint({ row }: { row: ShortcutRow }) {
  const sep = row.combo === 'plus' ? '+' : 'then'
  return (
    <span className="flex items-center gap-1 shrink-0">
      {row.keys.map((key, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="text-label text-text-4">{sep}</span>}
          <Kbd>{key}</Kbd>
        </Fragment>
      ))}
    </span>
  )
}
