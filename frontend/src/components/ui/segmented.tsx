'use client'

import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

// A choice between a few named options that applies at once: a date range,
// a grouping, a model. Not for on/off (that is a Switch) and not for moving
// between surfaces (that is ViewTabs). Radio semantics: one tab stop, arrows
// move the choice.

export interface SegmentedOption<K extends string> {
  value: K
  label: ReactNode
  /** Accessible name when the label is not plain text. */
  ariaLabel?: string
  title?: string
  disabled?: boolean
}

export interface SegmentedProps<K extends string> {
  options: readonly SegmentedOption<K>[]
  /** The chosen value; `null` when nothing is chosen (a toggle group that can be empty). */
  value: K | null
  onChange: (value: K) => void
  ariaLabel?: string
  ariaLabelledBy?: string
  size?: 'sm' | 'md'
  disabled?: boolean
  className?: string
}

export function Segmented<K extends string>({
  options, value, onChange, ariaLabel, ariaLabelledBy, size = 'md', disabled, className,
}: SegmentedProps<K>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const enabled = options.map((o, i) => (!o.disabled && !disabled ? i : -1)).filter(i => i >= 0)
  const current = options.findIndex(o => o.value === value)
  // With nothing chosen the first enabled segment holds the tab stop.
  const tabStop = current >= 0 ? current : enabled[0] ?? -1

  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const pos = enabled.indexOf(i)
    let next: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = enabled[(pos + 1) % enabled.length]
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = enabled[(pos - 1 + enabled.length) % enabled.length]
    else if (e.key === 'Home') next = enabled[0]
    else if (e.key === 'End') next = enabled[enabled.length - 1]
    if (next == null || next === i) return
    e.preventDefault()
    refs.current[next]?.focus()
    onChange(options[next].value)
  }

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn('seg titlebar-no-drag', size === 'sm' && 'seg-sm', className)}
    >
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={el => { refs.current[i] = el }}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          aria-label={o.ariaLabel}
          title={o.title}
          disabled={disabled || o.disabled}
          tabIndex={i === tabStop ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={e => onKeyDown(e, i)}
          className="seg-item"
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
