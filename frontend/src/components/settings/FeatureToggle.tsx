'use client'

import { useId, type ReactNode } from 'react'
import { Switch, Tip } from '@/components/ui'
import { cn } from '@/lib/utils'

// A deactivatable feature is on or off, so its control is a switch (HIG ›
// Toggles: "Use a toggle to help people choose between two opposing values").
// Same row anatomy as the other Settings rows: title and description on the
// left, the control on the right, centred on the title line.
//
// The whole row is a <label>, so clicking the title or the description
// toggles the switch too: one hit target, no dead zone between text and
// control. A disabled switch says why in its tooltip.
export function FeatureToggle({ label, sub, value, onChange, disabled = false, title }: {
  label: string
  sub: ReactNode
  value: boolean
  onChange: (enabled: boolean) => void
  disabled?: boolean
  /** Why the switch is disabled (tooltip). */
  title?: string
}) {
  const descId = useId()
  return (
    <label className={cn('flex items-start justify-between gap-6', disabled ? 'cursor-not-allowed' : 'cursor-default')}>
      <span className="min-w-0 max-w-2xl">
        <span className="block text-body font-medium text-text-1">{label}</span>
        <span id={descId} className="block text-label text-text-3 mt-0.5 text-pretty">{sub}</span>
      </span>
      <Tip label={disabled ? title : undefined}>
        <Switch
          checked={value}
          onChange={onChange}
          disabled={disabled}
          label={label}
          labelHidden
          aria-describedby={descId}
          className="shrink-0 mt-0.5"
        />
      </Tip>
    </label>
  )
}
