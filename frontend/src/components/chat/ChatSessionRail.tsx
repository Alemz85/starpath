'use client'

import { Plus, Trash2 } from 'lucide-react'
import { formatAge } from '@/lib/utils'
import type { ChatSessionMeta } from '@/lib/chat/types'
import { Button, Tip } from '@/components/ui'
import { OrbitalLoader } from '@/components/ui/orbital-loader'

interface ChatSessionRailProps {
  sessions: ChatSessionMeta[]
  selectedId: string | null
  /** The conversation whose reply is currently generating, if any. */
  liveSessionId: string | null
  canCreate: boolean
  /** Why New chat is off, when it is (demo, a reply running, already new). */
  createTitle?: string
  /** Demo mode: deleting writes the sessions file, so it is off with this reason. */
  readOnlyTitle?: string
  onSelect(id: string): void
  onCreate(): void
  onDelete(id: string): void
}

const EXACT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function exactTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : EXACT.format(d)
}

/** Conversation list — newest first, one live at a time. */
export function ChatSessionRail({
  sessions, selectedId, liveSessionId, canCreate, createTitle, readOnlyTitle, onSelect, onCreate, onDelete,
}: ChatSessionRailProps) {
  return (
    <aside
      className="w-[220px] shrink-0 flex flex-col border-r border-border-default/70"
      aria-label="Conversations"
    >
      <div className="p-2">
        <Button
          tone="ghost"
          size="sm"
          icon={<Plus size={14} aria-hidden />}
          onClick={onCreate}
          disabled={!canCreate}
          title={canCreate ? undefined : createTitle}
          tipSide="right"
          className="w-full justify-start"
        >
          New chat
        </Button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5" aria-label="Conversation list">
        {sessions.length === 0 && (
          <p className="px-2 py-1.5 text-label text-text-4 text-pretty">
            No conversations yet.
          </p>
        )}
        {sessions.map(session => {
          const active = session.id === selectedId
          const isLive = session.id === liveSessionId
          const title = session.title || 'New chat'
          const when = session.updatedAt || session.startedAt
          return (
            <div
              key={session.id}
              className={`group relative flex items-center h-9 rounded transition-colors duration-150 ease-quart ${
                active ? 'bg-accent-soft' : 'hover:bg-bg-elevated'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(session.id)}
                aria-current={active ? 'true' : undefined}
                // Plain concatenation, not cn(): tailwind-merge would read the
                // custom `text-body` size and the `text-text-*` colour as one group.
                className={`flex-1 min-w-0 h-full flex items-center text-left pl-2.5 pr-11 text-body rounded transition-colors duration-150 ease-quart ${
                  active ? 'text-text-1 font-medium' : 'text-text-2 group-hover:text-text-1'
                }`}
                title={title}
              >
                <span className="truncate">{title}</span>
              </button>

              {/* One 40px slot on the right: the age at rest, the delete
                  control on hover or keyboard focus, the running loader
                  while a reply is generating. Nothing in the row moves. */}
              <span className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-6 flex items-center justify-end">
                {isLive ? (
                  <Tip label="Reply in progress">
                    <span className="w-6 h-6 flex items-center justify-center">
                      <OrbitalLoader size={12} rings={1} />
                    </span>
                  </Tip>
                ) : (
                  <>
                    {when && (
                      <span
                        className="pr-1.5 text-label text-text-4 tabular-nums transition-opacity duration-150 ease-quart group-hover:opacity-0 group-focus-within:opacity-0"
                        title={exactTime(when)}
                        aria-hidden
                      >
                        {formatAge(when)}
                      </span>
                    )}
                    <Button
                      tone="ghost"
                      size="xs"
                      iconOnly
                      icon={<Trash2 size={12} aria-hidden />}
                      onClick={() => onDelete(session.id)}
                      disabled={!!readOnlyTitle}
                      title={readOnlyTitle ?? 'Delete conversation'}
                      aria-label={`Delete conversation ${title}`}
                      className={'absolute right-0 top-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 '
                        + 'disabled:opacity-0 group-hover:disabled:opacity-50 group-focus-within:disabled:opacity-50 [&:not(:disabled)]:hover:text-danger'}
                    />
                  </>
                )}
              </span>
            </div>
          )
        })}
      </nav>
    </aside>
  )
}
