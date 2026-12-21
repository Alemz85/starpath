'use client'

import { useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Briefcase, Check, ExternalLink, File, FileText, RotateCcw, X } from 'lucide-react'
import { Button, Chip, type ChipTone } from '@/components/ui'
import { cn, formatDay } from '@/lib/utils'
import {
  KIND_LABEL, SOURCE_LABEL, linkLabel,
  type AgentMessage, type MessageKind, type MessageLink, type MessageStatus,
} from '@/lib/messages'

// One message. Open: kind chip, source and age, title, the markdown body, its
// links, then Resolve (with an optional note) / Dismiss. Closed: the same card
// collapsed to one row (status, title, when, note) that expands on click and
// can be reopened.

export const KIND_TONE: Record<MessageKind, ChipTone> = {
  approval:   'accent',   // needs the user: the "act now" colour
  alert:      'danger',   // something failed or is stuck: a state
  suggestion: 'neutral',
  fyi:        'muted',
}

const LINK_ICON = { report: FileText, application: Briefcase, url: ExternalLink, file: File } as const

// A calendar day in the shared form ("20 Oct"), with the exact time for the
// tooltip. Messages carry full timestamps; formatDay reads the date part.
function when(iso: string | null): { day: string; full: string } {
  if (!iso) return { day: '', full: '' }
  const t = new Date(iso)
  if (isNaN(t.getTime())) return { day: iso, full: iso }
  const local = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
  return {
    day: formatDay(local),
    full: t.toLocaleString(undefined, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
  }
}

interface MessageCardProps {
  message: AgentMessage
  canWrite: boolean
  readOnlyTitle?: string
  onSetStatus: (id: string, status: MessageStatus, note?: string) => Promise<string | null>
  onOpenLink: (link: MessageLink) => void
}

export function MessageCard({ message: m, canWrite, readOnlyTitle, onSetStatus, onOpenLink }: MessageCardProps) {
  const [noting, setNoting] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<MessageStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const resolveRef = useRef<HTMLButtonElement>(null)
  const rowRef = useRef<HTMLButtonElement>(null)
  const open = m.status === 'open'
  const created = when(m.created_at)
  const closedAt = when(m.resolved_at)

  // Closing the note box puts focus back on the Resolve button it came from.
  const cancelNote = () => {
    setNoting(false)
    setNote('')
    requestAnimationFrame(() => resolveRef.current?.focus())
  }

  const act = async (status: MessageStatus, withNote?: string) => {
    setBusy(status)
    setError(null)
    const err = await onSetStatus(m.id, status, withNote)
    setBusy(null)
    if (err) setError(err)
    else { setNoting(false); setNote('') }
  }

  if (!open && !expanded) {
    return (
      <button
        ref={rowRef}
        type="button"
        onClick={() => setExpanded(true)}
        aria-expanded={false}
        className="w-full flex items-center gap-3 px-4 h-11 text-left border-b border-border-default/50 last:border-b-0 hover:bg-bg-elevated transition-colors duration-150 ease-quart focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40"
      >
        {/* A fixed slot so every title starts on the same line. */}
        <span className="w-[76px] shrink-0 flex">
          <Chip tone={m.status === 'resolved' ? 'success' : 'muted'} pill>
            {m.status === 'resolved' ? 'Resolved' : 'Dismissed'}
          </Chip>
        </span>
        <span className="text-body text-text-2 truncate min-w-0 flex-1" title={m.title}>{m.title}</span>
        {m.resolution_note && (
          <span className="text-label text-text-3 truncate min-w-0 max-w-[32ch]" title={m.resolution_note}>{m.resolution_note}</span>
        )}
        <span className="text-label text-text-4 shrink-0 w-[52px] text-right" title={closedAt.full}>{closedAt.day}</span>
      </button>
    )
  }

  return (
    <article
      className={cn(open ? 'card p-4' : 'px-4 py-4 border-b border-border-default/50 last:border-b-0')}
      aria-labelledby={`msg-${m.id}-title`}
    >
      <div className="flex items-center gap-2 mb-1.5 min-w-0">
        <Chip tone={KIND_TONE[m.kind]} pill className="shrink-0">{KIND_LABEL[m.kind]}</Chip>
        <span className="text-label text-text-3 truncate min-w-0">
          {SOURCE_LABEL[m.source]}<span className="text-text-4" aria-hidden> · </span><span title={created.full}>{created.day}</span>
        </span>
        {!open && (
          <span className="ml-auto text-label text-text-3 shrink-0" title={closedAt.full}>
            {m.status === 'resolved' ? 'Resolved' : 'Dismissed'} {closedAt.day}
          </span>
        )}
      </div>

      <h2 id={`msg-${m.id}-title`} className="text-section text-text-1 text-pretty max-w-[72ch]">{m.title}</h2>

      {m.body && (
        <div className="prose-report max-w-[72ch] mt-2">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.body}</ReactMarkdown>
        </div>
      )}

      {m.links.length > 0 && (
        // -ml-2 lines the first icon up with the text above (ghost xs pads 8px).
        <div className="flex flex-wrap gap-1 mt-3 -ml-2">
          {m.links.map((link, i) => {
            const Icon = LINK_ICON[link.kind]
            // A link that leaves the app (a web page, a file in its own app)
            // takes the hand; one that opens in place keeps the arrow (§ 8a).
            const leaves = link.kind === 'url' || link.kind === 'file'
            return (
              <Button
                key={`${link.kind}-${link.target}-${i}`}
                tone="ghost"
                size="xs"
                icon={<Icon size={12} aria-hidden />}
                onClick={() => onOpenLink(link)}
                title={link.kind === 'application' ? `Open application ${link.target} in Applying` : link.target}
                className={cn('max-w-[40ch] text-accent-text', leaves && 'cursor-pointer')}
              >
                <span className="truncate">{linkLabel(link)}</span>
              </Button>
            )
          })}
        </div>
      )}

      {!open && m.resolution_note && (
        <p className="mt-3 text-label text-text-2"><span className="text-text-3">Note:</span> {m.resolution_note}</p>
      )}

      {open && noting && (
        <div className="mt-3 flex flex-col gap-2">
          <label className="label" htmlFor={`msg-${m.id}-note`}>Note (optional)</label>
          <textarea
            id={`msg-${m.id}-note`}
            className="input min-h-[64px] py-2 resize-y"
            value={note}
            maxLength={2000}
            autoFocus
            placeholder="What you decided or did, for the agent that reads this later"
            onChange={e => setNote(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void act('resolved', note)
              if (e.key === 'Escape') { e.stopPropagation(); cancelNote() }
            }}
          />
          <div className="flex items-center gap-2">
            <Button tone="primary" size="sm" icon={<Check size={14} aria-hidden />} loading={busy === 'resolved'} onClick={() => void act('resolved', note)}>
              Mark resolved
            </Button>
            <Button tone="ghost" size="sm" onClick={cancelNote}>Cancel</Button>
          </div>
        </div>
      )}

      {error && <p className="mt-2 text-label text-danger" role="alert">{error}</p>}

      {!noting && (
        // A closed card leads with ghost buttons: pull them out by their
        // padding so the first label lines up with the text above.
        <div className={cn('mt-3 flex items-center gap-2', !open && '-ml-2.5')}>
          {open ? (
            <>
              <Button
                ref={resolveRef}
                size="sm"
                icon={<Check size={14} aria-hidden />}
                disabled={!canWrite || busy !== null}
                title={readOnlyTitle ?? 'Close it, with an optional note for the agent'}
                onClick={() => setNoting(true)}
              >
                Resolve
              </Button>
              <Button
                tone="ghost"
                size="sm"
                icon={<X size={14} aria-hidden />}
                loading={busy === 'dismissed'}
                disabled={!canWrite || busy !== null}
                title={readOnlyTitle ?? 'Close it without acting on it'}
                onClick={() => void act('dismissed')}
              >
                Dismiss
              </Button>
            </>
          ) : (
            <>
              <Button
                tone="ghost"
                size="sm"
                icon={<RotateCcw size={14} aria-hidden />}
                loading={busy === 'open'}
                disabled={!canWrite || busy !== null}
                title={readOnlyTitle}
                onClick={() => void act('open')}
              >
                Reopen
              </Button>
              <Button tone="ghost" size="sm" aria-expanded onClick={() => { setExpanded(false); requestAnimationFrame(() => rowRef.current?.focus()) }}>Collapse</Button>
            </>
          )}
        </div>
      )}
    </article>
  )
}
