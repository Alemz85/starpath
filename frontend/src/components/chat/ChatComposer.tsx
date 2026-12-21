'use client'

import { useLayoutEffect, useRef } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import { Button } from '@/components/ui'

interface ChatComposerProps {
  value: string
  /** A reply is generating (here or in another conversation): one at a time,
   *  so the send slot becomes Stop. The box stays editable for the next one. */
  live: boolean
  /** The live reply belongs to another conversation. */
  liveElsewhere?: boolean
  /** A send is on its way to main and has not started generating yet. */
  sending: boolean
  /** Demo mode: chat would act on fictional data, so sending is off. */
  readOnlyTitle?: string
  onChange(value: string): void
  onSend(): void
  onStop(): void
}

const MAX_HEIGHT_PX = 180

export function ChatComposer({
  value, live, liveElsewhere, sending, readOnlyTitle, onChange, onSend, onStop,
}: ChatComposerProps) {
  const ref = useRef<HTMLTextAreaElement>(null)

  // Grow with the draft up to a ceiling, then scroll inside the box. Measured
  // before paint so the box never shows a frame at the wrong height.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`
  }, [value])

  const off = !!readOnlyTitle
  const empty = !value.trim()
  const placeholder = off
    ? 'Chat is off while the demo is shown'
    : live ? 'Write your next message…' : 'Ask about your search…'

  return (
    <div className="shrink-0 px-6 pb-5 pt-2">
      <div className="mx-auto w-full max-w-[720px]">
        <div
          className={`card flex items-end gap-2 p-2 transition-[border-color,box-shadow] duration-150 ease-quart ${
            off ? '' : 'cursor-text focus-within:border-accent/60 focus-within:ring-[3px] focus-within:ring-accent/15'
          }`}
          onMouseDown={(e) => {
            // A click on the box's padding still lands in the field.
            if (e.target === e.currentTarget && !off) { e.preventDefault(); ref.current?.focus() }
          }}
        >
          <textarea
            ref={ref}
            rows={1}
            value={value}
            disabled={off}
            title={readOnlyTitle}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (!live && !sending) onSend()
              }
            }}
            placeholder={placeholder}
            aria-label="Message"
            aria-describedby="chat-composer-note"
            className="flex-1 min-w-0 resize-none border-0 bg-transparent px-1.5 py-1 text-body leading-5 text-text-1 placeholder:text-text-4 outline-none disabled:cursor-not-allowed selectable"
          />
          {/* One 28px slot: Send (off while empty), a spinner while the
              message goes out, Stop while a reply is generating. */}
          {live ? (
            <Button
              tone="stop"
              size="sm"
              iconOnly
              icon={<Square size={10} className="fill-current" aria-hidden />}
              onClick={onStop}
              aria-label={liveElsewhere ? 'Stop the reply in the other conversation' : 'Stop the reply'}
              className="shrink-0"
            />
          ) : (
            <Button
              tone="primary"
              size="sm"
              iconOnly
              icon={<ArrowUp size={14} aria-hidden />}
              onClick={onSend}
              loading={sending}
              disabled={off || empty}
              title={readOnlyTitle ?? (empty ? undefined : 'Send · Shift+Enter for a new line')}
              aria-label="Send message"
              className="shrink-0"
            />
          )}
        </div>
        <p id="chat-composer-note" className="mt-2 text-center text-label text-text-4 text-pretty">
          Chat never sends anything for you, and its answers can be wrong: check the report before you act.
        </p>
      </div>
    </div>
  )
}
