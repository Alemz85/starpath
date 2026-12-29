// Chat — the main process half of the conversational tab.
//
// This file is thin glue on purpose: the reducer, the session-store
// transforms, the CLI arg builder, and the stream interpretation are all pure
// modules under `src/lib/chat/` (compiled into this bundle via
// tsconfig.electron.json). What lives here is the part that genuinely needs
// the main process:
//
//   - ownership of the single live generation (a second `chat:send` while one
//     runs is rejected rather than queued — two `claude` children writing to
//     one transcript has no coherent reading),
//   - the child spawn / stream loop / kill,
//   - persistence to `<chat dir>/{sessions,runtime}.json` — `<data root>/chat/`
//     for a private or external root (backed up with the rest of it),
//     `{userData}/chat-demo/` in demo mode, `{userData}/chat/` before a
//     private root exists. Main picks the folder (lib/dataRootMain.ts →
//     chatDirFor) and re-points it with setChatDir() whenever the data root
//     moves,
//   - the `chat:*` IPC surface.
//
// Persistence is JSON, NOT the SQLite cache: that cache is fully derivable
// from the repo's Markdown/TSV and must stay that way (frontend/ARCHITECTURE.md),
// and a conversation is not derivable from anything.
//
// Reattach: the runtime snapshot is written through every transition (throttled
// for the high-frequency text/work ones), so a renderer that remounts — tab
// switch, reload, or a relaunch after a quit — calls `chat:state`, gets the
// partial answer plus the sequence it ended at, and keeps folding envelopes
// from there. A snapshot found still-live at startup has no child behind it
// any more, so it is restored as `interrupted` with its partial answer intact.

import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { ipcMain, type BrowserWindow } from 'electron'
import type { ModelAlias } from '../src/types'
import type {
  ChatProposalDecision,
  ChatRuntimeEnvelope,
  ChatRuntimeSnapshot,
  ChatSessionsFile,
} from '../src/lib/chat/types'
import { signalGroup, stopGroup } from '../src/lib/spawnRunner'
import { isLivePhase } from '../src/lib/chat/types'
import { withCardDigest } from '../src/lib/chat/digest'
import {
  MAX_RUNTIME_BYTES,
  reduceRuntime,
  restoreRuntime,
  utf8Length,
  type ChatRuntimeAction,
} from '../src/lib/chat/runtime'
import {
  appendMessage,
  createSession,
  deleteSession,
  deriveTitle,
  emptySessionsFile,
  getSession,
  listSessions,
  parseSessionsFile,
  serializeSessionsFile,
  setClaudeSessionId,
  setProposalDecision,
} from '../src/lib/chat/sessions'
import { buildChatClaudeArgs, CHAT_SYSTEM_PROMPT_FILE } from '../src/lib/chat/args'
import {
  extractClaudeCliFailure,
  interpretChatEvent,
  newChatStreamState,
  splitStreamChunk,
  extractPermissionDenials,
  permissionDenialMessage,
} from '../src/lib/chat/stream'

const PERSIST_THROTTLE_MS = 200
const CHAT_EVENT_CHANNEL = 'chat:event'

export interface ChatDeps {
  /** Configured repo root — the spawn's cwd. null while onboarding. */
  getRepoPath: () => string | null
  getWindow: () => BrowserWindow | null
  /** PATH-augmented env used by every other spawn in main (plus
   *  STARPATH_DATA for a demo or external data root). */
  getEnv: () => NodeJS.ProcessEnv
  /** Model alias for chat turns; undefined lets the CLI default apply. */
  getModel: () => ModelAlias | undefined
  /** Absolute system-prompt file for a repo-relative one (private overrides
   *  applied; the repo default on any error). */
  resolveSystemPrompt: (rel: string) => Promise<string>
  /** A refusal message when sending is not allowed (demo mode), else null. */
  refuseSend: () => Promise<string | null>
  /** The chat worker's permission flags (scripts/lib/worker-capabilities.mjs,
   *  kind `chat`: attended, acceptEdits + deny list). A failure refuses the send. */
  getPermissionArgs: () => Promise<string[]>
}

// ─── Persisted runtime ────────────────────────────────────────────────────────

class ChatRuntimeFile {
  private current: ChatRuntimeSnapshot | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly filePath: string) {}

  /** Read the last snapshot; a live one becomes `interrupted`. */
  restore(): void {
    let raw: string
    try {
      raw = fs.readFileSync(this.filePath, 'utf-8')
    } catch {
      return
    }
    if (utf8Length(raw) > MAX_RUNTIME_BYTES) return
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    const step = restoreRuntime(parsed, new Date().toISOString())
    if (!step) return
    this.current = step.snapshot
    this.flush()
  }

  snapshot(): ChatRuntimeSnapshot | null {
    return this.current ? structuredClone(this.current) : null
  }

  isLive(): boolean {
    return isLivePhase(this.current?.phase)
  }

  /** Reduce + persist. Terminal transitions write through immediately. */
  dispatch(action: ChatRuntimeAction): ChatRuntimeEnvelope | null {
    const step = reduceRuntime(this.current, action, new Date().toISOString())
    this.current = step.snapshot
    if (action.type === 'text' || action.type === 'work' || action.type === 'resume-available') {
      this.scheduleFlush()
    } else {
      this.flush()
    }
    return step.envelope
  }

  flush(): void {
    this.cancelScheduledFlush()
    if (!this.current) return
    const serialized = JSON.stringify(this.current)
    // The reducer's per-field caps keep this well under the ceiling; a blown
    // budget means a cap regressed, and dropping the write is better than
    // growing an unbounded file in the user's app data.
    if (utf8Length(serialized) > MAX_RUNTIME_BYTES) return
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp`
      fs.writeFileSync(tmp, serialized, { encoding: 'utf-8', mode: 0o600 })
      fs.renameSync(tmp, this.filePath)
    } catch (e) {
      console.error('[chat] runtime persist failed:', e)
    }
  }

  clear(): void {
    this.cancelScheduledFlush()
    this.current = null
    try { fs.rmSync(this.filePath, { force: true }) } catch { /* already gone */ }
    try { fs.rmSync(`${this.filePath}.tmp`, { force: true }) } catch { /* already gone */ }
  }

  private scheduleFlush(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush()
    }, PERSIST_THROTTLE_MS)
    this.timer.unref?.()
  }

  private cancelScheduledFlush(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = null
  }
}

// ─── Module state ─────────────────────────────────────────────────────────────

interface ActiveChat {
  sessionId: string
  generationId: string
  child: ChildProcess
  /** Set by chat:stop — a SIGTERM'd run completes rather than fails. */
  stopped: boolean
}

let deps: ChatDeps | null = null
let runtime: ChatRuntimeFile | null = null
let sessionsPath = ''
let chatDir: string | null = null
let active: ActiveChat | null = null

function requireDeps(): ChatDeps {
  if (!deps) throw new Error('chat IPC is not registered')
  return deps
}

// ─── Sessions file ────────────────────────────────────────────────────────────

// `file` defaults to the current folder's sessions.json; a running reply
// passes the path it started with, so a data-root switch mid-reply never
// writes one root's conversation into another's file.
function readSessions(file: string = sessionsPath): ChatSessionsFile {
  if (!file) return emptySessionsFile()
  try {
    return parseSessionsFile(fs.readFileSync(file, 'utf-8'))
  } catch {
    return emptySessionsFile()
  }
}

function writeSessions(data: ChatSessionsFile, file: string = sessionsPath): void {
  if (!file) return
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, serializeSessionsFile(data), { encoding: 'utf-8', mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (e) {
    console.error('[chat] sessions persist failed:', e)
  }
}

// ─── Envelope plumbing ────────────────────────────────────────────────────────

function emit(envelope: ChatRuntimeEnvelope | null): void {
  if (!envelope) return
  const window = deps?.getWindow()
  if (window && !window.isDestroyed()) window.webContents.send(CHAT_EVENT_CHANNEL, envelope)
}

function dispatch(action: ChatRuntimeAction): void {
  if (!runtime) return
  emit(runtime.dispatch(action))
}

// ─── Send ─────────────────────────────────────────────────────────────────────

async function sendMessage(
  sessionId: unknown,
  message: unknown,
): Promise<{ sessionId: string; generationId: string }> {
  const d = requireDeps()
  const refusal = await d.refuseSend()
  if (refusal) throw new Error(refusal)
  // Resolved before any state changes: everything after this await runs in
  // one synchronous stretch, so two racing sends still meet the `active`
  // guard below rather than both spawning.
  const systemPromptFile = await d.resolveSystemPrompt(CHAT_SYSTEM_PROMPT_FILE)
  const permissionArgs = await d.getPermissionArgs()
  const store = runtime
  if (!store) throw new Error('Chat is not ready yet.')
  if (active || store.isLive()) throw new Error('A chat reply is already running.')
  if (typeof message !== 'string') throw new Error('message must be text')
  const prompt = message.trim()
  if (!prompt) throw new Error('message cannot be empty')
  if (sessionId !== null && sessionId !== undefined && typeof sessionId !== 'string') {
    throw new Error('sessionId must be a string or null')
  }
  const repoPath = d.getRepoPath()
  if (!repoPath) throw new Error('No repository is configured yet.')

  const ownSessionsPath = sessionsPath
  // Runtime transitions for this reply go to the runtime it started on; after
  // a data-root switch (setChatDir) that runtime is gone and they are dropped.
  const dispatchOwn = (action: ChatRuntimeAction): void => {
    if (runtime === store) dispatch(action)
  }
  const now = new Date().toISOString()
  let file = readSessions()
  let session = typeof sessionId === 'string' ? getSession(file, sessionId) : null
  if (!session) {
    const created = createSession(file, {
      id: randomUUID(),
      now,
      title: deriveTitle(prompt),
    })
    file = created.file
    session = created.session
  }

  // The user's turn is persisted before the spawn: if the CLI dies on launch
  // the transcript still shows what was asked. Every message carries an id —
  // proposal block ids are derived from it, which is what lets a Confirm
  // decision be recorded against the exact turn that proposed it.
  file = appendMessage(file, session.id, {
    role: 'user', content: prompt, ts: now, id: randomUUID(),
  })
  writeSessions(file)

  dispatch({ type: 'begin', generationId: randomUUID(), sessionId: session.id, message: prompt })
  const snapshot = store.snapshot()
  const generationId = snapshot?.generationId ?? ''
  if (session.claudeSessionId) dispatch({ type: 'resume-available', available: true })

  // Card decisions the agent hasn't seen ride in front of this turn's prompt
  // (lib/chat/digest); the transcript keeps the user's own words.
  const agentPrompt = withCardDigest(prompt, session)
  const args = buildChatClaudeArgs(agentPrompt, {
    permissionArgs,
    resumeId: session.claudeSessionId,
    model: d.getModel() ?? null,
    systemPromptFile,
  })
  // stdio ['ignore','pipe','pipe'] closes stdin — same reason as shell:spawn:
  // `claude -p` otherwise waits on stdin before it starts.
  let child: ChildProcess
  try {
    child = spawn('claude', args, {
      cwd: repoPath,
      shell: false,
      env: d.getEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      // Its own process group, so Stop also reaches the scripts it started.
      detached: process.platform !== 'win32',
    })
  } catch (e) {
    // A synchronous spawn failure would otherwise strand the runtime in
    // `starting` and block every later send.
    dispatch({
      type: 'failed',
      message: `failed to start the claude CLI: ${e instanceof Error ? e.message : String(e)}`,
    })
    throw e
  }
  active = { sessionId: session.id, generationId, child, stopped: false }
  dispatch({ type: 'running' })

  const streamState = newChatStreamState()
  let assistantText = ''
  let buffer = ''
  let stderr = ''
  let spawnError: string | null = null
  let cliFailure: string | null = null
  let denied: string[] = []
  const sessionRowId = session.id

  const handleEvent = (event: unknown): void => {
    cliFailure = extractClaudeCliFailure(event) ?? cliFailure
    denied = extractPermissionDenials(event) ?? denied
    for (const directive of interpretChatEvent(event, streamState)) {
      if (directive.kind === 'session') {
        writeSessions(setClaudeSessionId(readSessions(ownSessionsPath), sessionRowId, directive.id), ownSessionsPath)
        dispatchOwn({ type: 'resume-available', available: true })
      } else if (directive.kind === 'text') {
        assistantText += directive.text
        dispatchOwn({ type: 'text', text: directive.text })
      } else {
        dispatchOwn({
          type: 'work',
          kind: directive.entry.kind,
          label: directive.entry.label,
          detail: directive.entry.detail,
        })
      }
    }
  }

  child.stdout?.on('data', (chunk: Buffer) => {
    const result = splitStreamChunk(buffer, chunk.toString())
    buffer = result.buffer
    for (const event of result.events) handleEvent(event)
  })
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  child.on('error', (err: Error) => {
    spawnError = `failed to start the claude CLI: ${err.message}`
  })
  child.on('close', (code: number | null) => {
    const trailing = splitStreamChunk(buffer, '\n')
    for (const event of trailing.events) handleEvent(event)
    const stopped = active?.generationId === generationId && active.stopped
    if (active?.generationId === generationId) active = null

    if (assistantText.trim()) {
      writeSessions(appendMessage(readSessions(ownSessionsPath), sessionRowId, {
        role: 'assistant',
        content: assistantText,
        ts: new Date().toISOString(),
        id: randomUUID(),
      }), ownSessionsPath)
    }

    // A call on chat's deny list fails the turn visibly instead of reading
    // as an answer that quietly skipped a step.
    if (denied.length > 0 && !stopped) {
      dispatchOwn({ type: 'failed', message: permissionDenialMessage(denied) })
    } else if (code === 0 || stopped) {
      dispatchOwn({ type: 'completed' })
    } else {
      const detail =
        spawnError ||
        cliFailure ||
        stderr.trim().split('\n').slice(-3).join(' ').slice(0, 500) ||
        `the claude CLI exited with code ${code}`
      dispatchOwn({ type: 'failed', message: detail })
    }
  })

  return { sessionId: session.id, generationId }
}

function stopMessage(sessionId: unknown): boolean {
  if (!active || typeof sessionId !== 'string' || active.sessionId !== sessionId) return false
  active.stopped = true
  dispatch({ type: 'stopping' })
  const { pid } = active.child
  if (pid === undefined) return false
  void stopGroup(pid)
  return true
}

// ─── Proposal decisions ───────────────────────────────────────────────────────

const MAX_DECISION_ID_CHARS = 200
const MAX_DECISION_DETAIL_CHARS = 300

function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value || value.length > MAX_DECISION_ID_CHARS) {
    throw new Error(`${field} must be a non-empty string of at most ${MAX_DECISION_ID_CHARS} characters`)
  }
  return value
}

/**
 * Validate a renderer-supplied decision at the IPC boundary. `at` is stamped
 * HERE rather than taken from the caller — a renderer clock has no authority
 * over what the transcript says happened when.
 *
 * The write itself is not validated here: the tracker was already written by
 * the renderer through `lib/applicationsDoc.ts`, and this only records that the
 * user decided. Everything this guards is shape.
 */
function normalizeDecision(value: unknown, at: string): ChatProposalDecision {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('decision must be an object')
  }
  const record = value as Record<string, unknown>
  if (record.status !== 'applied' && record.status !== 'dismissed') {
    throw new Error("decision.status must be 'applied' or 'dismissed'")
  }
  if (record.detail !== undefined && typeof record.detail !== 'string') {
    throw new Error('decision.detail must be a string')
  }
  const decision: ChatProposalDecision = { status: record.status, at }
  if (typeof record.detail === 'string' && record.detail) {
    decision.detail = record.detail.slice(0, MAX_DECISION_DETAIL_CHARS)
  }
  return decision
}

/**
 * Quit cleanup — called from main's before-quit alongside the other child-
 * process kills. The in-flight generation is marked interrupted and written
 * through, so the next launch can show the partial answer instead of losing it.
 */
export function killChatChild(): void {
  if (active) {
    if (runtime?.isLive()) runtime.dispatch({ type: 'interrupted' })
    if (active.child.pid !== undefined) signalGroup(active.child.pid, 'SIGTERM')
    active = null
  }
  runtime?.flush()
}

// ─── IPC ──────────────────────────────────────────────────────────────────────

/**
 * Point chat persistence at a folder (main calls this at startup and every
 * time the data root moves). A reply still running against the old folder is
 * stopped and recorded there as interrupted — its transcript belongs to the
 * data it was talking about.
 */
export function setChatDir(dir: string): void {
  if (chatDir === dir && runtime) return
  if (active) {
    if (runtime?.isLive()) emit(runtime.dispatch({ type: 'interrupted' }))
    if (active.child.pid !== undefined) void stopGroup(active.child.pid)
    active = null
  }
  runtime?.flush()
  chatDir = dir
  sessionsPath = path.join(dir, 'sessions.json')
  runtime = new ChatRuntimeFile(path.join(dir, 'runtime.json'))
  runtime.restore()
}

/** The folder chat currently persists to (null before setChatDir). */
export function getChatDir(): string | null {
  return chatDir
}

export function registerChat(dependencies: ChatDeps): void {
  deps = dependencies

  ipcMain.handle('chat:send', (_e, sessionId: unknown, message: unknown) =>
    sendMessage(sessionId, message))

  ipcMain.handle('chat:stop', (_e, sessionId: unknown) => stopMessage(sessionId))

  ipcMain.handle('chat:state', () => runtime?.snapshot() ?? null)

  ipcMain.handle('chat:sessions', () => listSessions(readSessions()))

  ipcMain.handle('chat:session-get', (_e, id: unknown) => {
    if (typeof id !== 'string') return null
    return getSession(readSessions(), id)
  })

  ipcMain.handle('chat:session-new', () => {
    const { file, session } = createSession(readSessions(), {
      id: randomUUID(),
      now: new Date().toISOString(),
    })
    writeSessions(file)
    const { messages: _messages, ...meta } = session
    return meta
  })

  // Records what the user did with one proposal card. Idempotent by
  // construction: `setProposalDecision` refuses to overwrite a block that
  // already carries a decision, so a double-fired Confirm can't rewrite an
  // applied card. Returns the refreshed session so the renderer paints the
  // final state without a second round-trip.
  ipcMain.handle('chat:proposal-decision', (
    _e,
    sessionId: unknown,
    messageId: unknown,
    blockId: unknown,
    decision: unknown,
  ) => {
    const session = requireId(sessionId, 'sessionId')
    const message = requireId(messageId, 'messageId')
    const block = requireId(blockId, 'blockId')
    const normalized = normalizeDecision(decision, new Date().toISOString())

    const file = readSessions()
    const next = setProposalDecision(file, session, message, block, normalized)
    if (next === file) throw new Error('that proposal is no longer in the conversation')
    writeSessions(next)
    return getSession(next, session)
  })

  ipcMain.handle('chat:session-delete', (_e, id: unknown) => {
    if (typeof id !== 'string') return false
    if (active?.sessionId === id) {
      throw new Error('Cannot delete a conversation while its reply is running.')
    }
    writeSessions(deleteSession(readSessions(), id))
    if (runtime?.snapshot()?.sessionId === id) runtime.clear()
    return true
  })
}
