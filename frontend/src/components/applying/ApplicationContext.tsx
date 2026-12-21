'use client'

import { useEffect, useState } from 'react'
import { Check, Pencil, Plus, UserCheck, X } from 'lucide-react'
import { useDataStore } from '@/store/data'
import { useWriteGate } from '@/store/dataRoot'
import { Button, Chip, SectionHeading } from '@/components/ui'
import { metaFor, referralLabel, timingSummary, type AppMetaEntry, type AppMetaPatch } from '@/lib/appMeta'
import type { ApplicationEntry } from '@/types'
import { cn, formatDay as formatCalendarDay } from '@/lib/utils'

// The application's context, as the report dossier's Context tab shows it:
// who referred it, the dates around it (applied, posting closed, outcome)
// with plain timing read-outs, and dated notes. Every edit goes through the
// store to main (scripts/lib/app-meta.mjs under the tracker lock), so the
// file stays the source of truth. Demo mode reads normally and disables the
// writes.

// The app's one calendar-day form ("14 Sep", the year only when it is not
// this year); an absent date stays empty here rather than "—".
const formatDay = (iso: string | null): string => (iso ? formatCalendarDay(iso) : '')

const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The referral badge: an accent chip with the referrer's name. */
export function ReferralChip({ entry, className }: { entry: AppMetaEntry | null; className?: string }) {
  const label = referralLabel(entry?.referral)
  if (!entry?.referral || !label) return null
  const r = entry.referral
  const title = [label, r.contact != null ? `network contact #${r.contact}` : '', r.date ? `submitted ${formatDay(r.date)}` : '']
    .filter(Boolean).join(' · ')
  return (
    <Chip tone="accent" icon={<UserCheck size={11} />} className={className} title={title}>
      {label}
    </Chip>
  )
}

export function ApplicationContext({ app }: { app: ApplicationEntry }) {
  const entry = useDataStore(s => metaFor(s.appMeta, app))
  const update = useDataStore(s => s.updateAppMeta)
  const { canWrite, readOnlyTitle } = useWriteGate()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const save = async (what: string, patch: AppMetaPatch): Promise<boolean> => {
    setBusy(what)
    setError(null)
    try {
      const res = await update(app, patch)
      if (!res) { setError(readOnlyTitle ?? 'Changes are off right now.'); return false }
      if (!res.ok) { setError(res.error); return false }
      return true
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-8 max-w-[680px]">
      <ReferralSection entry={entry} canWrite={canWrite} readOnlyTitle={readOnlyTitle} busy={busy} save={save} />
      <TimingSection entry={entry} canWrite={canWrite} readOnlyTitle={readOnlyTitle} busy={busy} save={save} />
      <NotesSection entry={entry} canWrite={canWrite} readOnlyTitle={readOnlyTitle} busy={busy} save={save} />
      {error && <p className="text-label text-danger -mt-4" role="alert">{error}</p>}
    </div>
  )
}

interface SectionProps {
  entry: AppMetaEntry | null
  canWrite: boolean
  readOnlyTitle: string | undefined
  busy: string | null
  save: (what: string, patch: AppMetaPatch) => Promise<boolean>
}

// ─── Referral ────────────────────────────────────────────────────────────────

function ReferralSection({ entry, canWrite, readOnlyTitle, busy, save }: SectionProps) {
  const r = entry?.referral ?? null
  const [editing, setEditing] = useState(false)
  const [by, setBy] = useState('')
  const [contact, setContact] = useState('')
  const [date, setDate] = useState('')

  useEffect(() => {
    if (!editing) return
    setBy(r?.by ?? '')
    setContact(r?.contact != null ? String(r.contact) : '')
    setDate(r?.date ?? '')
  }, [editing, r])

  const contactOk = contact === '' || /^[1-9]\d*$/.test(contact)
  const canSave = (by.trim() !== '' || contact !== '') && contactOk

  const submit = async () => {
    if (!canSave) return
    const ok = await save('referral', { referral: { by: by.trim(), contact: contact === '' ? null : Number(contact), date: date || null } })
    if (ok) setEditing(false)
  }

  return (
    <section data-slug="referral">
      <SectionHeading
        title="Referral"
        action={!editing && (
          <Button
            tone="ghost" size="xs" icon={r ? <Pencil size={12} /> : <Plus size={12} />}
            disabled={!canWrite} title={readOnlyTitle ?? undefined}
            onClick={() => setEditing(true)}
          >
            {r ? 'Edit' : 'Add referral'}
          </Button>
        )}
      />
      {!editing && (
        r ? (
          <div className="flex flex-col gap-1.5">
            <ReferralChip entry={entry} className="self-start" />
            <p className="text-label text-text-3">
              {[
                r.contact != null ? `Network contact #${r.contact}` : null,
                r.date ? `Submitted ${formatDay(r.date)}` : 'Submission date not recorded',
              ].filter(Boolean).join(' · ')}
            </p>
          </div>
        ) : (
          <p className="text-body text-text-3">No referral recorded: this one reads as a cold application.</p>
        )
      )}
      {editing && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-[1fr_120px_160px] gap-3">
            <label className="block">
              <span className="label block">Referred by</span>
              <input className="input mt-1" value={by} maxLength={200} autoFocus placeholder="Name" onChange={e => setBy(e.target.value)} />
            </label>
            <label className="block">
              <span className="label block">Network row</span>
              <input className="input mt-1" value={contact} inputMode="numeric" placeholder="#" onChange={e => setContact(e.target.value.trim())} />
            </label>
            <label className="block">
              <span className="label block">Submitted</span>
              <input type="date" className="input mt-1" value={date} max={todayIso()} onChange={e => setDate(e.target.value)} />
            </label>
          </div>
          {!contactOk && <p className="text-label text-danger">The network row is the contact's number in data/network.md.</p>}
          <div className="flex items-center gap-2">
            <Button tone="primary" size="sm" icon={<Check size={14} />} disabled={!canSave} loading={busy === 'referral'} onClick={() => void submit()}>
              Save referral
            </Button>
            <Button tone="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
            {r && (
              <>
                <span className="flex-1" />
                <Button
                  tone="ghost" size="sm" className="hover:text-danger" loading={busy === 'clear-referral'}
                  onClick={async () => { if (await save('clear-referral', { referral: null })) setEditing(false) }}
                >
                  Remove referral
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

// ─── Timing ──────────────────────────────────────────────────────────────────

const DATE_FIELDS = [
  { key: 'applied_at', label: 'Applied' },
  { key: 'posting_closed_at', label: 'Posting closed' },
  { key: 'outcome_at', label: 'Outcome' },
] as const

type DateKey = typeof DATE_FIELDS[number]['key']

function TimingSection({ entry, canWrite, readOnlyTitle, busy, save }: SectionProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Record<DateKey, string>>({ applied_at: '', posting_closed_at: '', outcome_at: '' })

  useEffect(() => {
    if (!editing) return
    setDraft({
      applied_at: entry?.applied_at ?? '',
      posting_closed_at: entry?.posting_closed_at ?? '',
      outcome_at: entry?.outcome_at ?? '',
    })
  }, [editing, entry])

  const known = DATE_FIELDS.filter(f => entry?.[f.key])
  const summary = entry ? timingSummary(entry) : []

  const submit = async () => {
    const patch: AppMetaPatch = {}
    for (const f of DATE_FIELDS) {
      if ((entry?.[f.key] ?? '') !== draft[f.key]) patch[f.key] = draft[f.key] || null
    }
    if (!Object.keys(patch).length) { setEditing(false); return }
    if (await save('timing', patch)) setEditing(false)
  }

  return (
    <section data-slug="timing">
      <SectionHeading
        title="Timing"
        action={!editing && (
          <Button tone="ghost" size="xs" icon={<Pencil size={12} />} disabled={!canWrite} title={readOnlyTitle ?? undefined} onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
      />
      {!editing && (
        known.length ? (
          <div className="flex flex-col gap-2">
            <dl className="grid grid-cols-[120px_1fr] gap-y-1 text-label">
              {known.map(f => (
                <div key={f.key} className="contents">
                  <dt className="text-text-3">{f.label}</dt>
                  <dd className="text-text-1">{formatDay(entry![f.key])}</dd>
                </div>
              ))}
            </dl>
            {summary.length > 0 && <p className="text-label text-text-3">{summary.join(' · ')}</p>}
          </div>
        ) : (
          <p className="text-body text-text-3">No dates yet. Record when you applied, when the posting closed and when you heard back.</p>
        )
      )}
      {editing && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-3 gap-3">
            {DATE_FIELDS.map(f => (
              <label key={f.key} className="block">
                <span className="label block">{f.label}</span>
                <input
                  type="date" className="input mt-1" value={draft[f.key]}
                  onChange={e => setDraft(d => ({ ...d, [f.key]: e.target.value }))}
                />
              </label>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Button tone="primary" size="sm" icon={<Check size={14} />} loading={busy === 'timing'} onClick={() => void submit()}>
              Save dates
            </Button>
            <Button tone="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  )
}

// ─── Notes ───────────────────────────────────────────────────────────────────

function NotesSection({ entry, canWrite, readOnlyTitle, busy, save }: SectionProps) {
  const notes = entry?.notes ?? []
  const [text, setText] = useState('')

  const add = async () => {
    const t = text.trim()
    if (!t) return
    if (await save('note', { addNote: { text: t } })) setText('')
  }

  return (
    <section data-slug="notes">
      <SectionHeading title="Notes" meta={notes.length ? String(notes.length) : undefined} />
      {notes.length > 0 ? (
        <ul className="flex flex-col">
          {notes.map((n, i) => (
            <li key={`${i}:${n.date}:${n.text.slice(0, 20)}`} className="group flex items-start gap-3 py-2 border-b border-border-default/50 last:border-b-0">
              <span className="w-[88px] shrink-0 text-label text-text-3 tabular-nums pt-px">{n.date ? formatDay(n.date) : 'Undated'}</span>
              <p className="flex-1 min-w-0 text-body text-text-1 whitespace-pre-wrap break-words">{n.text}</p>
              <Button
                tone="ghost" size="xs" iconOnly icon={<X size={12} />}
                aria-label="Delete note" title={readOnlyTitle ?? 'Delete note'}
                disabled={!canWrite || busy != null}
                // Shown on row hover or focus, holding its slot; `.btn:disabled`
                // sets its own opacity, so the disabled state is revealed the same way.
                className={cn(
                  'shrink-0 hover:text-danger opacity-0 disabled:opacity-0 focus-visible:opacity-100',
                  'group-hover:opacity-100 group-focus-within:opacity-100 group-hover:disabled:opacity-50 transition-opacity duration-150',
                )}
                onClick={() => void save(`remove-${i}`, { removeNote: i })}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-body text-text-3">No notes yet. Note what happened and when: timing, who you spoke to, what you would do differently.</p>
      )}
      <div className="mt-4 flex flex-col gap-2">
        <label className="label" htmlFor="app-context-note">Add a note</label>
        <textarea
          id="app-context-note"
          className="input min-h-[72px] py-2 resize-y"
          value={text}
          maxLength={4000}
          disabled={!canWrite}
          title={readOnlyTitle ?? undefined}
          placeholder="e.g. Rejected by email three days after the posting closed, no test invite"
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void add() }}
        />
        <div className="flex items-center gap-2">
          <Button tone="secondary" size="sm" icon={<Plus size={14} />} disabled={!canWrite || !text.trim()} loading={busy === 'note'} onClick={() => void add()}>
            Add note
          </Button>
          <span className="text-label text-text-4">Dated today · ⌘↩ to add</span>
        </div>
      </div>
    </section>
  )
}
