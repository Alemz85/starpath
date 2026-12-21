'use client'

import { useEffect, useRef, useState, KeyboardEvent } from 'react'
import { Search, X } from 'lucide-react'
import { clsx } from 'clsx'
import { Tip } from '@/components/ui'
import { onAppCommand } from '@/lib/appCommands'
import { splitTrailingToken, type FilterChip } from '@/lib/filterChips'

const TOKEN_SUGGESTIONS = [
  { token: 'company:',   hint: 'filter by company name' },
  { token: 'verdict:',   hint: 'go, stretch, solid, growth, thin, skip, blocked' },
  { token: 'eligibility:', hint: 'green, amber, red' },
  { token: 'tier:',      hint: 'T1, T2, T3, T4' },
  { token: 'archetype:', hint: 'filter by role archetype' },
  { token: 'location:',  hint: 'filter by city/country' },
  { token: 'type:',      hint: 'full-time, contract…' },
  { token: 'min-match:', hint: 'minimum Match (1–10)' },
  { token: 'min-ease:',  hint: 'minimum Ease (1–10)' },
]

interface FilterBarProps {
  /** The text still being typed. */
  value: string
  onChange: (v: string) => void
  /** Applied filters, oldest first, shown as chips before the text. */
  chips: FilterChip[]
  onRemoveChip: (id: string) => void
  /** Backspace in an empty box: remove the most recent chip. */
  onRemoveLastChip: () => void
  /** A complete token typed in the box (`company:Acme`) becomes a chip. */
  onCommitToken: (token: string) => void
  /** The clear button: text and every chip. */
  onClearAll: () => void
}

export function FilterBar({ value, onChange, chips, onRemoveChip, onRemoveLastChip, onCommitToken, onClearAll }: FilterBarProps) {
  const [focused, setFocused] = useState(false)
  const [activeIdx, setActiveIdx] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const chipsRef = useRef<HTMLDivElement>(null)

  // The newest chip is the one just added: keep it in view when the strip
  // is longer than the box.
  useEffect(() => {
    const el = chipsRef.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [chips.length])

  const isEmpty = value.trim() === ''
  const showSuggestions = focused && isEmpty
  const hasAnything = !isEmpty || chips.length > 0

  // A token followed by a space (or Enter) leaves the text and becomes a chip.
  const commitTrailing = (text: string): boolean => {
    const split = splitTrailingToken(text)
    if (!split) return false
    onCommitToken(split.token)
    onChange(split.rest ? `${split.rest} ` : '')
    return true
  }
  const handleChange = (text: string) => {
    if (/\s$/.test(text) && commitTrailing(text)) return
    onChange(text)
  }

  // Reset active index whenever dropdown opens/closes
  useEffect(() => {
    if (!showSuggestions) setActiveIdx(-1)
  }, [showSuggestions])

  const insertToken = (token: string) => {
    onChange(token)
    // Place cursor at end of inserted token so user can type value right away
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(token.length, token.length)
      }
    })
  }

  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (value) onChange('')
      else inputRef.current?.blur()
      return
    }

    // Backspace with nothing typed (caret at the start) removes the last chip.
    if (e.key === 'Backspace' && value === '' && chips.length > 0) {
      e.preventDefault()
      onRemoveLastChip()
      return
    }

    if (showSuggestions) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIdx(i => Math.min(i + 1, TOKEN_SUGGESTIONS.length - 1))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIdx(i => Math.max(i - 1, 0))
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && activeIdx >= 0) {
        e.preventDefault()
        insertToken(TOKEN_SUGGESTIONS[activeIdx].token)
        setActiveIdx(-1)
        return
      }
    }

    if (e.key === 'Enter' && commitTrailing(value)) e.preventDefault()
  }

  // Global "/" shortcut: focus the search box from anywhere in the
  // Database view, so the <kbd>/</kbd> hint is truthful. Ignore it while a
  // modifier is held or the user is already typing in a field. FilterBar
  // unmounts with the Database view, so the cleanup scopes this to it.
  // (globalThis.KeyboardEvent — not the React synthetic type imported above.)
  useEffect(() => {
    const handler = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement
      const typing =
        el instanceof HTMLElement &&
        (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      if (typing) return
      e.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // Edit › Find (⌘F) in the menu bar lands here too.
  useEffect(() => onAppCommand('search', () => inputRef.current?.focus()), [])

  return (
    // min-w-0: however many chips there are, the box gives way, never the
    // view options beside it.
    <div className="relative flex-1 min-w-0">
      {/* The box: the applied filters as chips, then the text. Styled as an
          input (focus ring on the whole box); clicking anywhere focuses the
          text field. */}
      <div
        onMouseDown={e => { if (e.target === e.currentTarget) { e.preventDefault(); inputRef.current?.focus() } }}
        className={clsx(
          'h-9 w-full flex items-center gap-1 pl-9 pr-9 rounded-md border bg-bg-base cursor-text',
          'transition-[border-color,box-shadow] duration-150',
          focused ? 'border-accent/60 ring-[3px] ring-accent/15' : 'border-border-default',
        )}
      >
        {chips.length > 0 && (
          <div ref={chipsRef} className="flex items-center gap-1 min-w-0 shrink overflow-x-auto no-scrollbar" role="list" aria-label="Applied filters">
            {chips.map(chip => (
              <span key={chip.id} role="listitem" className="chip chip-accent shrink-0 max-w-[220px] pr-0.5">
                <span className="truncate" title={chip.label}>{chip.label}</span>
                <button
                  type="button"
                  onMouseDown={e => { e.preventDefault(); onRemoveChip(chip.id) }}
                  className="inline-flex items-center justify-center w-4 h-4 rounded-full text-current opacity-70 hover:opacity-100 hover:bg-accent/15 transition-[opacity,background-color] duration-150"
                  aria-label={`Remove filter ${chip.label}`}
                  tabIndex={-1}
                >
                  <X size={11} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={e => handleChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onKeyDown={handleKey}
          placeholder={chips.length > 0 ? 'Add a filter…' : 'Search listings or type a token filter…'}
          aria-label="Search and filter listings"
          aria-expanded={showSuggestions}
          aria-haspopup="listbox"
          aria-activedescendant={activeIdx >= 0 ? `token-suggestion-${activeIdx}` : undefined}
          role="combobox"
          className="flex-1 min-w-[120px] h-full bg-transparent text-body text-text-1 placeholder:text-text-4 outline-none"
          spellCheck={false}
        />
      </div>
      <Search
        size={14}
        className={clsx(
          'absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none transition-colors duration-150',
          focused ? 'text-accent-text' : 'text-text-4',
        )}
        aria-hidden
      />
      <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center">
        {hasAnything && (
          <Tip label="Clear search and filters">
            <button
              type="button"
              onMouseDown={e => { e.preventDefault(); onClearAll() }}
              onClick={e => { if (e.detail === 0) { onClearAll(); inputRef.current?.focus() } }}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-text-4 hover:text-text-2 hover:bg-bg-elevated transition-colors duration-150"
              aria-label="Clear search and filters"
            >
              <X size={13} aria-hidden />
            </button>
          </Tip>
        )}
        {!hasAnything && !focused && <kbd className="kbd pointer-events-none mr-1" aria-hidden>/</kbd>}
      </div>

      {showSuggestions && (
        <div
          ref={listRef}
          role="listbox"
          aria-label="Token filter suggestions"
          className="absolute top-full left-0 mt-1 w-[440px] max-w-full bg-bg-base border border-border-default rounded-xl shadow-menu z-40 p-1 animate-pop-in origin-top-left"
        >
          <div className="flex items-center justify-between gap-3 px-2 pt-1.5 pb-2">
            <span className="label">Token filters</span>
            <span className="text-label text-text-4">↑↓ to move · Enter to insert</span>
          </div>
          {TOKEN_SUGGESTIONS.map(({ token, hint }, idx) => {
            const isActive = idx === activeIdx
            return (
              <button
                key={token}
                type="button"
                id={`token-suggestion-${idx}`}
                role="option"
                aria-selected={isActive}
                onMouseDown={e => { e.preventDefault(); insertToken(token) }}
                onMouseEnter={() => setActiveIdx(idx)}
                className={clsx(
                  'w-full h-8 flex items-center gap-3 px-2 rounded text-left transition-colors duration-150',
                  isActive ? 'bg-accent-soft' : 'hover:bg-bg-elevated',
                )}
              >
                <span className="text-body font-medium text-accent-text w-24 shrink-0">{token}</span>
                <span className="text-label text-text-3 truncate">{hint}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
