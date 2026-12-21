'use client'

import { useEffect, useRef, type RefObject } from 'react'

// Focus handling for an edge sheet (the report dossier, the positioning
// report): DESIGN-meta § 7a Focus.
//
// - On open, focus moves into the sheet (the sheet itself, so the first Tab
//   lands on its first control and nothing shows a ring unasked).
// - Tab and Shift+Tab stay inside the sheet.
// - Escape closes the sheet only when it is the top layer: a menu, popover or
//   dialog opened above it (portalled after it in the document) closes first.
// - On close, focus goes back to whatever had it before the sheet opened.

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])', '[contenteditable="true"]',
].join(',')

// Layers that sit above the sheet and own Escape while they are open.
const LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

function isVisible(el: HTMLElement): boolean {
  return el.offsetParent !== null || el.getClientRects().length > 0
}

export function useSheetFocus(sheetRef: RefObject<HTMLElement | null>, onClose: () => void) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sheet.focus({ preventScroll: true })

    // Another layer opened above the sheet (portalled after it) owns the
    // keyboard while it is open.
    const layerAbove = () => Array.from(document.querySelectorAll<HTMLElement>(LAYERS)).some(el =>
      el !== sheet && !sheet.contains(el) && isVisible(el) &&
      (sheet.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    )

    // Read before Radix's own capture listener hides (and unmounts) the tip.
    let tipWasOpen = false
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape') tipWasOpen = document.querySelector('.tip') != null
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return
      if (layerAbove()) return
      if (e.key === 'Escape') {
        // Something inside handled it (an inline editor cancelling, say) —
        // unless that something was only a hover label: Radix marks Escape
        // handled when it hides a tooltip, and a tooltip is not a layer.
        if (e.defaultPrevented && !tipWasOpen) return
        closeRef.current()
        return
      }
      if (e.defaultPrevented) return
      const items = Array.from(sheet.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(isVisible)
      if (items.length === 0) { e.preventDefault(); return }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!sheet.contains(active)) {
        e.preventDefault(); (e.shiftKey ? last : first).focus()
      } else if (e.shiftKey && (active === first || active === sheet)) {
        e.preventDefault(); last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault(); first.focus()
      }
    }

    window.addEventListener('keydown', onKeyCapture, true)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true)
      document.removeEventListener('keydown', onKey)
      if (previous && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [sheetRef])
}
