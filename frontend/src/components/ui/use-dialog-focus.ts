'use client'

import { useEffect, useRef, type RefObject } from 'react'

// Focus behaviour for a hand-built dialog (DESIGN-meta § 7a Focus): on open,
// focus moves to `initial` (its first field, or its primary action when it
// has none), falling back to the first enabled control; Tab and Shift-Tab
// cycle inside the dialog; Escape closes it and stops there, so the layer
// under it stays open; on close, focus goes back to whatever opened it.
// The one focus behaviour for every hand-built dialog, sheet and popover that
// takes over the keyboard. Layers stack: only the top one answers Escape and
// traps Tab, so a confirmation over a sheet closes alone.

// Open layers, oldest first. The last one owns the keyboard.
const layers: symbol[] = []

const FOCUSABLE = 'input:not([disabled]), button:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'

export function useDialogFocus(
  dialogRef: RefObject<HTMLElement | null>,
  onEscape: () => void,
  initial?: RefObject<HTMLElement | null>,
) {
  const escapeRef = useRef(onEscape)
  escapeRef.current = onEscape

  useEffect(() => {
    const opener = document.activeElement
    const layer = Symbol('dialog')
    layers.push(layer)
    const dialog = dialogRef.current
    const first = () => dialog?.querySelector<HTMLElement>(FOCUSABLE) ?? null
    const target = initial?.current && !initial.current.hasAttribute('disabled') ? initial.current : first()
    ;(target ?? dialog)?.focus({ preventScroll: true })

    const onKey = (e: KeyboardEvent) => {
      if (layers[layers.length - 1] !== layer) return
      if (e.key === 'Escape') {
        e.preventDefault()
        // Stop here: a layer below listening on the document must not close too.
        e.stopImmediatePropagation()
        escapeRef.current()
        return
      }
      if (e.key !== 'Tab' || !dialogRef.current) return
      const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (items.length === 0) { e.preventDefault(); return }
      const firstEl = items[0]
      const lastEl = items[items.length - 1]
      const inside = dialogRef.current.contains(document.activeElement)
      if (e.shiftKey && (document.activeElement === firstEl || !inside)) {
        e.preventDefault()
        lastEl.focus()
      } else if (!e.shiftKey && (document.activeElement === lastEl || !inside)) {
        e.preventDefault()
        firstEl.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      const i = layers.indexOf(layer)
      if (i >= 0) layers.splice(i, 1)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
    // Runs once per open: the dialog mounts when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
