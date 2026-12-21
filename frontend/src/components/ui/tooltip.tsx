'use client'

import type { ReactElement, ReactNode } from 'react'
import * as RadixTooltip from '@radix-ui/react-tooltip'

// The one hover label. Use it on controls whose meaning is not written on
// them (icon-only buttons) and on disabled controls that owe a reason. Text
// that is merely truncated keeps the native `title`, so the full string is
// selectable by assistive tech and shows without a styled bubble on every row.
//
// Timing follows the toolbar rule: the first tip waits, then moving to a
// neighbour shows the next one at once, without its entrance.

export function TipProvider({ children }: { children: ReactNode }) {
  return (
    <RadixTooltip.Provider delayDuration={450} skipDelayDuration={350} disableHoverableContent>
      {children}
    </RadixTooltip.Provider>
  )
}

export interface TipProps {
  /** The label. Falsy renders the child untouched. */
  label: ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  /** One focusable element; it receives the trigger props, no wrapper is added. */
  children: ReactElement
}

export function Tip({ label, side = 'top', align = 'center', children }: TipProps) {
  if (label == null || label === false || label === '') return children
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content className="tip" side={side} align={align} sideOffset={6} collisionPadding={8}>
          {label}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  )
}
