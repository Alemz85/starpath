'use client'

import { useEffect, useRef, useState } from 'react'
import { Download, Copy, FileDown, Check, ChevronDown } from 'lucide-react'
import { clsx } from 'clsx'
import { Button } from '@/components/ui'
import type { ScoreEntry } from '@/types'
import { serializeRows, downloadText, exportFilename } from '@/lib/export'
import { onAppCommand } from '@/lib/appCommands'

// Title-bar export control for the Database lens. Opens a small dropdown
// (mirrors the RowActionPopover styling) with two outputs: copy a TSV blob
// to the clipboard, or download a CSV. `rows` is the already-filtered,
// entity-flattened list — what export produces is exactly what the user
// is looking at.
export function ExportMenu({ rows }: { rows: ScoreEntry[] }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const disabled = rows.length === 0
  // Opened from the keyboard (or the menu bar), focus lands on the first item;
  // a mouse open leaves it where it is.
  const [focusOnOpen, setFocusOnOpen] = useState(false)

  // File › Export Database… (⇧⌘E) in the menu bar.
  useEffect(() => onAppCommand('export', () => { if (!disabled) { setFocusOnOpen(true); setOpen(true) } }), [disabled])

  useEffect(() => {
    if (open && focusOnOpen) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [open, focusOnOpen])

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    setFocusOnOpen(false)
    if (restoreFocus) buttonRef.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const onDocMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(true); return }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
      if (items.length === 0) return
      e.preventDefault()
      const at = items.indexOf(document.activeElement as HTMLElement)
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
    // Defer the click listener a tick so the opening click doesn't also
    // close the menu (same trick as RowActionPopover).
    const t = window.setTimeout(() => document.addEventListener('mousedown', onDocMouseDown), 0)
    document.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(serializeRows(rows, 'tsv'))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // Clipboard blocked (rare in Electron) — fail quietly; Download still works.
    }
    close(true)
  }

  const handleDownload = () => {
    downloadText(exportFilename('csv'), serializeRows(rows, 'csv'), 'text/csv')
    close(true)
  }

  return (
    <div ref={ref} className="titlebar-no-drag relative">
      <Button
        ref={buttonRef}
        tone="ghost"
        size="sm"
        onClick={(e) => {
          if (disabled) return
          if (open) { close(false); return }
          // detail 0 = Enter or Space, not a pointer.
          setFocusOnOpen(e.detail === 0)
          setOpen(true)
        }}
        disabled={disabled}
        title={disabled ? 'No rows to export: the filters match nothing' : open ? undefined : 'Export the filtered table'}
        aria-haspopup="menu"
        aria-expanded={open}
        icon={copied ? <Check size={13} className="text-success" aria-hidden /> : <Download size={13} aria-hidden />}
        trailing={
          <ChevronDown
            size={12}
            className={clsx('text-text-4 transition-transform duration-150', open && 'rotate-180')}
            aria-hidden
          />
        }
      >
        {/* "Copied" replaces the label in place; both are laid in one grid
            cell so the button keeps the wider width and never shifts. */}
        <span className="inline-grid">
          <span className={clsx('col-start-1 row-start-1', copied && 'invisible')} aria-hidden={copied}>Export</span>
          <span className={clsx('col-start-1 row-start-1', !copied && 'invisible')} aria-hidden={!copied}>Copied</span>
        </span>
      </Button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Export"
          className="absolute right-0 top-full mt-1 w-64 rounded-xl border border-border-default bg-bg-base shadow-menu p-1 z-50 animate-pop-in origin-top-right"
        >
          <div className="label px-2 pt-1.5 pb-2">
            Export {rows.length} {rows.length === 1 ? 'row' : 'rows'}
          </div>
          <MenuItem
            icon={Copy}
            label="Copy to clipboard"
            hint="TSV · paste into Sheets / Excel"
            onClick={handleCopy}
          />
          <MenuItem
            icon={FileDown}
            label="Download CSV"
            hint={exportFilename('csv')}
            onClick={handleDownload}
          />
        </div>
      )}
    </div>
  )
}

function MenuItem({
  icon: Icon, label, hint, onClick,
}: {
  icon: React.ElementType
  label: string
  hint?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="group w-full flex items-center gap-2.5 px-2 py-1.5 rounded text-left text-text-2 hover:bg-bg-elevated hover:text-text-1 focus-visible:outline-none focus-visible:bg-bg-elevated focus-visible:text-text-1 transition-colors duration-150"
    >
      <Icon size={14} className="shrink-0 text-text-3 group-hover:text-text-2 group-focus-visible:text-text-2" aria-hidden />
      <span className="flex-1 min-w-0">
        <span className="block text-body truncate">{label}</span>
        {hint && <span className="block text-label text-text-4 truncate">{hint}</span>}
      </span>
    </button>
  )
}
