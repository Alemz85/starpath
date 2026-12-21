'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowDown, ChevronRight, RotateCcw, Terminal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { isLivePhase } from '@/lib/chat/types'
import type { ChatProposalDecision, ChatRuntimeSnapshot, ChatSession } from '@/lib/chat/types'
import { splitChatContent } from '@/lib/chat/blocks'
import type { ChatProposal } from '@/lib/chat/proposals'
import { EmptyState } from '@/components/shared/EmptyState'
import { Button, Tip } from '@/components/ui'
import { OrbitalLoader } from '@/components/ui/orbital-loader'
import type { ProposalLock } from './ChatProposalCard'
import { ChatBlockCard, PendingBlockCard } from './cards/ChatBlockCard'

// Openers that are genuinely answerable from the repo's own data — each one
// maps to files the agent can read (pipeline, scouting tiers, deadlines) rather
// than to general career advice.
const SUGGESTIONS = [
  'What should I act on today, and why that first?',
  'Which of my tier-2 listings deserve a second look?',
  'Where is my pipeline thinnest right now?',
]

/** How the transcript talks to ChatView about proposal cards. The view owns
 *  the write (through the applications.md mutators) and the single-flight
 *  guard; the transcript only routes clicks and reads back state. */
export interface ProposalHandlers {
  /** The one decision in flight, or null. Single-flight across all cards. */
  busy: { blockId: string; kind: 'applying' | 'dismissing' } | null
  /** blockId → last transient failure, cleared on retry. */
  errors: Record<string, string>
  /** `proposal` is the block as edited on the card (a status move's date
   *  and stage), not necessarily as the agent wrote it. */
  onConfirm(blockId: string, messageId: string, proposal: ChatProposal): void
  onDismiss(blockId: string, messageId: string, proposal: ChatProposal): void
}

interface ChatTranscriptProps {
  session: ChatSession | null
  /** The live/last generation, only when it belongs to this conversation. */
  runtime: ChatRuntimeSnapshot | null
  /** True while any generation is running — cards stay locked until it lands. */
  generating: boolean
  proposals: ProposalHandlers
  /** Why the suggestions can't be sent right now (demo, a reply running). */
  suggestionsOff?: string
  onSuggestion(prompt: string): void
  /** Re-send the last question after a failed reply; absent when sending is off. */
  onRetry?(prompt: string): void
}

/** How close to the bottom still counts as "at the bottom" (px). */
const STICK_PX = 120

export function ChatTranscript({
  session, runtime, generating, proposals, suggestionsOff, onSuggestion, onRetry,
}: ChatTranscriptProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // Follow the newest text only while the person is at the bottom; scrolling
  // up to reread lets go, and "Latest" (or reaching the bottom) takes it back.
  const followOutput = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  const messages = session?.messages ?? []
  const streaming = isLivePhase(runtime?.phase)
  const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant')
  const lastUser = [...messages].reverse().find(m => m.role === 'user')

  // Once a finished generation has been folded into the session file, the
  // runtime turn would render the same answer twice. Prefix rather than
  // equality: the session store's per-message cap is tighter than the
  // runtime's partial-answer cap, so a very long answer persists truncated.
  const alreadyPersisted =
    !!runtime?.assistantText &&
    !!lastAssistant?.content &&
    runtime.assistantText.startsWith(lastAssistant.content)
  const showRuntimeText = !!runtime?.assistantText && !alreadyPersisted
  const showRuntimeTurn = !!runtime && (
    showRuntimeText ||
    streaming ||
    runtime.phase === 'interrupted' ||
    runtime.phase === 'failed'
  )

  const toBottom = useCallback((smooth = false) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }, [])

  useEffect(() => {
    followOutput.current = true
    setAtBottom(true)
    toBottom()
  }, [session?.id, toBottom])

  useEffect(() => {
    if (followOutput.current) toBottom()
  }, [messages.length, runtime?.assistantText, runtime?.lastSequence, toBottom])

  // The viewport shrinks when the composer grows and the content grows when a
  // card resolves its data; either way, a follower stays pinned to the end.
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { if (followOutput.current) toBottom() })
    observer.observe(el)
    observer.observe(content)
    return () => observer.disconnect()
  }, [toBottom])

  const empty = messages.length === 0 && !showRuntimeTurn

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
    <div
      ref={scrollRef}
      className="flex-1 overflow-y-auto px-6 pt-6 pb-4"
      onScroll={(event) => {
        const el = event.currentTarget
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
        followOutput.current = near
        setAtBottom(prev => (prev === near ? prev : near))
      }}
    >
      <div
        ref={contentRef}
        className={cn('mx-auto w-full max-w-[720px]', empty ? 'min-h-full flex flex-col justify-center' : 'space-y-6')}
      >
        {empty ? (
          <EmptyState
            title="Ask about your search"
            hint="Answers are read live from your own pipeline, reports and trackers, not from a summary."
            className="pb-12"
            action={(
              <ul className="mt-2 flex flex-col items-center gap-2" aria-label="Suggested questions">
                {SUGGESTIONS.map(prompt => (
                  <li key={prompt}>
                    <SuggestionChip prompt={prompt} off={suggestionsOff} onPick={onSuggestion} />
                  </li>
                ))}
              </ul>
            )}
          />
        ) : (
          <>
            {messages.map((message, index) => (
              message.role === 'user' ? (
                <UserTurn key={`${message.ts}-${index}`} content={message.content} />
              ) : (
                <AssistantTurn
                  key={`${message.ts}-${index}`}
                  content={message.content}
                  messageId={message.id ?? null}
                  decisions={message.proposalDecisions}
                  // A persisted turn is actionable unless a generation is
                  // running — one write at a time, same rule as the composer.
                  lock={generating ? 'streaming' : null}
                  proposals={proposals}
                />
              )
            ))}

            {showRuntimeTurn && runtime && (
              <div className="space-y-2">
                {showRuntimeText
                  ? (
                    <AssistantTurn
                      content={runtime.assistantText}
                      streaming={streaming}
                      // The live turn isn't in the session file yet, so there
                      // is no message to record a decision against. It re-renders
                      // as a persisted turn (with working buttons) the moment
                      // the generation lands.
                      messageId={null}
                      lock={streaming ? 'streaming' : 'unpersisted'}
                      proposals={proposals}
                    />
                  )
                  : streaming && runtime.workLog.length === 0
                    ? (
                      <p className="flex items-center gap-2 h-6 text-label text-text-3" role="status">
                        <OrbitalLoader size={14} rings={2} className="shrink-0" />
                        Reading your pipeline…
                      </p>
                    )
                    : null}
                <WorkLog runtime={runtime} running={streaming} />
                {runtime.phase === 'interrupted' && (
                  <p className="text-label text-text-3 text-pretty">
                    Reply interrupted. The text above is what arrived before it stopped.
                  </p>
                )}
                {runtime.phase === 'failed' && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <p role="alert" className="min-w-0 text-label text-danger text-pretty break-words">
                      {runtime.error || 'The reply failed before it finished.'}
                    </p>
                    {onRetry && lastUser && (
                      <Button
                        tone="secondary"
                        size="xs"
                        icon={<RotateCcw size={12} aria-hidden />}
                        onClick={() => onRetry(lastUser.content)}
                        title="Ask the last question again"
                        className="shrink-0"
                      >
                        Retry
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>

    {!empty && !atBottom && (
      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
        <Button
          tone="secondary"
          size="xs"
          pill
          icon={<ArrowDown size={12} aria-hidden />}
          onClick={() => { followOutput.current = true; setAtBottom(true); toBottom(true) }}
          className="pointer-events-auto shadow-menu animate-fade-in"
        >
          {streaming ? 'Follow the reply' : 'Latest'}
        </Button>
      </div>
    )}
    </div>
  )
}

/** A suggested opener. Off (demo, a reply running) it stays focusable and says why. */
function SuggestionChip({ prompt, off, onPick }: { prompt: string; off?: string; onPick(prompt: string): void }) {
  return (
    <Tip label={off}>
      <button
        type="button"
        aria-disabled={off ? true : undefined}
        onClick={() => { if (!off) onPick(prompt) }}
        className={cn(
          'chip chip-md h-7 px-3 text-text-2 transition-colors duration-150 ease-quart',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
          off
            ? 'cursor-not-allowed opacity-60'
            : 'hover:border-border-strong hover:bg-bg-base hover:text-text-1 active:bg-bg-panel',
        )}
      >
        {prompt}
      </button>
    </Tip>
  )
}

/** Fenced code scrolls sideways inside its own box instead of widening the
 *  transcript; the inline-code wash is dropped inside it. */
function CodeBlock(props: ComponentPropsWithoutRef<'pre'>) {
  const { node: _node, ...rest } = props as ComponentPropsWithoutRef<'pre'> & { node?: unknown }
  return (
    <pre
      {...rest}
      tabIndex={0}
      className="my-3 p-3 rounded bg-bg-panel overflow-x-auto text-label leading-relaxed whitespace-pre [overflow-wrap:normal] [&>code]:bg-transparent [&>code]:p-0"
    />
  )
}

const MARKDOWN_COMPONENTS = { pre: CodeBlock }

const STREAMING_CARET =
  "[&>:last-child]:after:content-[''] [&>:last-child]:after:inline-block [&>:last-child]:after:ml-0.5 " +
  '[&>:last-child]:after:w-[2px] [&>:last-child]:after:h-[14px] [&>:last-child]:after:align-[-2px] ' +
  '[&>:last-child]:after:bg-accent [&>:last-child]:after:animate-pulse'

function UserTurn({ content }: { content: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[70%] min-w-0 px-3.5 py-2 rounded-lg bg-bg-elevated text-body text-text-1 whitespace-pre-wrap break-words selectable">
        {content}
      </div>
    </div>
  )
}

/**
 * Assistant markdown uses the app's existing report-prose renderer
 * (ReactMarkdown + remark-gfm + `.prose-report`, the same pairing
 * ReportSlideOver and ReportsView use) — one markdown treatment app-wide, and
 * no new dependency.
 *
 * `starpath:` fences are lifted out of the prose and rendered as cards
 * (`lib/chat/blocks.ts`): reference cards that read the live store, and
 * Confirm cards for proposed writes. A fence still arriving shows a skeleton;
 * one that doesn't validate stays in the markdown and draws as an ordinary
 * code block, so a malformed block degrades to exactly what it looked like
 * before cards existed — never a half-card.
 */
function AssistantTurn({
  content, streaming = false, messageId = null, decisions, lock = null, proposals,
}: {
  content: string
  streaming?: boolean
  messageId?: string | null
  decisions?: Record<string, ChatProposalDecision>
  lock?: ProposalLock
  proposals?: ProposalHandlers
}) {
  // A turn with no persisted id can't carry a decision, so its blocks get a
  // throwaway namespace — they render, but Confirm is locked (see `lock`).
  const segments = useMemo(
    () => splitChatContent(content, messageId ?? 'live', streaming),
    [content, messageId, streaming],
  )
  const lastIndex = segments.length - 1

  return (
    <div className="space-y-3">
      {segments.map((segment, index) => {
        if (segment.kind === 'markdown') {
          return (
            <div
              key={`md-${index}`}
              className={cn(
                'prose-report max-w-[70ch] min-w-0 break-words',
                // The caret rides at the end of the last line of text
                // instead of opening a line of its own under it.
                streaming && index === lastIndex && STREAMING_CARET,
              )}
            >
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>{segment.text}</ReactMarkdown>
            </div>
          )
        }
        if (segment.kind === 'pending') {
          return <PendingBlockCard key={segment.id} tag={segment.tag} />
        }
        const busy = proposals?.busy ?? null
        return (
          <ChatBlockCard
            key={segment.id}
            block={segment.block}
            state={{
              decision: decisions?.[segment.id] ?? null,
              error: proposals?.errors[segment.id] ?? null,
              busy: busy?.blockId === segment.id,
              applying: busy?.blockId === segment.id && busy.kind === 'applying',
              lock: messageId ? lock : (lock ?? 'unpersisted'),
              onConfirm: (proposal) => {
                if (messageId) proposals?.onConfirm(segment.id, messageId, proposal)
              },
              onDismiss: (proposal) => {
                if (messageId) proposals?.onDismiss(segment.id, messageId, proposal)
              },
            }}
          />
        )
      })}
    </div>
  )
}

/**
 * Compact work log — one line saying what the agent is doing, expandable into
 * the full trail. Tool labels come from `chatToolLabel`, which wraps the same
 * `formatToolUse` the Activity panel uses, so a Bash call reads identically in
 * both places.
 */
function WorkLog({ runtime, running }: { runtime: ChatRuntimeSnapshot; running: boolean }) {
  const [open, setOpen] = useState(false)
  const entries = runtime.workLog
  if (entries.length === 0) return null
  const latest = entries[entries.length - 1]

  return (
    <div className="text-label text-text-3">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-label={`${running ? 'Working' : 'Steps taken'}: ${entries.length}. Latest: ${latest.label}`}
        className="inline-flex items-center gap-1.5 max-w-full h-6 -ml-1.5 px-1.5 rounded hover:bg-bg-elevated hover:text-text-2 transition-colors duration-150 ease-quart"
      >
        {running
          ? <OrbitalLoader size={12} rings={1} className="shrink-0" />
          : <Terminal size={12} className="shrink-0" aria-hidden />}
        <span className="truncate font-mono" title={latest.label}>{latest.label}</span>
        <span className="shrink-0 text-text-4 tabular-nums" aria-hidden>{entries.length}</span>
        <ChevronRight
          size={12}
          className={cn('shrink-0 transition-transform duration-200 ease-quart', open && 'rotate-90')}
          aria-hidden
        />
      </button>
      {open && (
        <ol className="mt-1.5 pl-4 space-y-1 border-l border-border-default">
          {entries.map(entry => (
            <li key={`${entry.sequence}-${entry.label}`} className="font-mono truncate" title={entry.detail || entry.label}>
              {entry.label}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
