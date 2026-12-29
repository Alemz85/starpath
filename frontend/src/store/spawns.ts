/**
 * Global registry of running shell spawns.
 *
 * Owns one IPC subscription pair (output + done) at module load so output
 * keeps streaming into the right buffer even when no view is mounted.
 * Components read state via the Zustand selector — no component subscribes
 * to IPC directly anymore.
 */

import { create } from 'zustand'
import { ipc } from '@/lib/ipc'
import { useAppStore } from './app'
import { canWriteNow } from './dataRoot'
import { DEMO_READ_ONLY_TOOLTIP } from '@/lib/dataRoot'
import {
  claudeArgs,
  NON_INTERACTIVE_SUFFIX,
  humanizeJsonlChunk,
  isAuthFailureText,
  diagnoseFailureText,
  decideFinishStatus,
  PERMISSION_BLOCKED_PREFIX,
  RUN_NO_RESULT,
  type RunResult,
} from '@/lib/spawnFormat'
import { spawnSource, type SpawnUsage } from '@/lib/usage'
import { recordAppUsage } from '@/lib/usageLog'
import { blockedRunNotice } from '@/lib/blockedRunNotice'

// Re-exported for API stability — call sites across the app import these from
// '@/store/spawns'. The implementations now live in lib/spawnFormat.ts so the
// pure formatting/diagnosis core is testable without zustand/ipc/window.
export { claudeArgs, NON_INTERACTIVE_SUFFIX }

const OUTPUT_CAP = 1000

export type SpawnStatus = 'running' | 'done' | 'error' | 'killed'

/** Rebuilds a run's args for a retry: a prompt carries its date and a batch id
 *  meant for one run only, so running it again verbatim would pick up files the
 *  failed run left behind. */
export type RebuildArgs = () => string[] | Promise<string[]>

export interface SpawnRecord {
  /** What the run is (one per button, or per listing): how views find it. */
  id: string
  /** This one run of `id`: what main knows the process by. A late event from an
   *  earlier run of the same id carries another runId and is ignored. */
  runId: string
  label: string
  status: SpawnStatus
  output: string[]
  startedAt: number
  endedAt?: number
  exitCode?: number
  /** Underlying executable — used by the activity panel to brand running
   *  Claude spawns with the Claude logo. Not all spawns are AI-driven. */
  tool: 'claude' | 'node' | 'shell'
  /** Command + args captured at start so a failed run can be retried from the
   *  activity panel without the originating view: with fresh args when the
   *  caller gave a `rebuild`, verbatim otherwise. */
  cmd: string
  args: string[]
  rebuild?: RebuildArgs
  /** Set once the user has seen this failure (visited the Activity tab).
   *  Drives the sidebar's "N failed" badge so a run that dies in the
   *  background gets noticed, then stops nagging once acknowledged. */
  acked?: boolean
  /** Tokens and cost, from the `result` event the Claude CLI ends its stream
   *  with. Set only for claude spawns that got that far (a killed run has none). */
  usage?: SpawnUsage
  /** How a claude run ended, from its final `result` event (lib/spawnFormat
   *  › RunResult). Absent for node/shell spawns and runs that died first. */
  result?: RunResult
  /** Calls the worker's permissions refused in a run that still finished its
   *  job: the run is `done`, shown as done with warnings. */
  warnings?: string[]
}

// Per-spawn carry-over buffer for split JSONL lines. The pure humanizer
// (humanizeJsonlChunk in lib/spawnFormat) is fed the previous buffer and
// returns the leftover partial line; the store owns the id→buffer map and
// clears it on start/clear so a re-run never inherits a stale half-line.
const jsonlLineBuffer: Record<string, string> = {}

function humanizeJsonlLines(id: string, chunk: string): { lines: string[]; usage?: SpawnUsage; result?: RunResult } {
  const { lines, buffer, usage, result } = humanizeJsonlChunk(jsonlLineBuffer[id] ?? '', chunk)
  jsonlLineBuffer[id] = buffer
  return { lines, usage, result }
}

let runSeq = 0
const newRunId = (id: string) => `${id}#${Date.now().toString(36)}-${++runSeq}`

/** The records without `id`. A run still going there is not dropped: it moves
 *  to its own runId, so it stays in Activity, keeps its output apart from the
 *  next run's, and can still be stopped. */
function vacate(spawns: Record<string, SpawnRecord>, id: string): Record<string, SpawnRecord> {
  const { [id]: rec, ...rest } = spawns
  const buffer = jsonlLineBuffer[id]
  delete jsonlLineBuffer[id]  // a new run of this id never inherits a stale half-line
  if (rec?.status !== 'running') return rest
  if (buffer) jsonlLineBuffer[rec.runId] = buffer
  return { ...rest, [rec.runId]: { ...rec, id: rec.runId } }
}

interface SpawnsState {
  spawns: Record<string, SpawnRecord>
  start:        (id: string, label: string, cmd: string, args: string[], rebuild?: RebuildArgs) => void
  retry:        (id: string) => Promise<void>
  appendOutput: (id: string, chunk: string) => void
  finish:       (id: string, exitCode: number) => void
  kill:         (id: string) => void
  clear:        (id: string) => void
  acknowledgeFailures: () => void
}

export const useSpawnsStore = create<SpawnsState>((set, get) => ({
  spawns: {},

  start: (id, label, cmd, args, rebuild) => {
    const runId = newRunId(id)
    const tool: SpawnRecord['tool'] =
      cmd === 'claude' ? 'claude' :
      cmd === 'node'   ? 'node'   : 'shell'
    set({ spawns: vacate(get().spawns, id) })
    // Demo mode is read-only: every spawn is work that writes (scans,
    // evaluations, tailoring). The buttons are disabled there; this is the
    // backstop, recorded as a failed run so it shows up in Activity instead
    // of silently doing nothing (main refuses the spawn as well).
    if (!canWriteNow()) {
      const now = Date.now()
      set(state => ({
        spawns: {
          ...state.spawns,
          [id]: {
            id, runId, label, status: 'error', output: [`${DEMO_READ_ONLY_TOOLTIP}: this action is disabled while the demo is shown.`],
            startedAt: now, endedAt: now, exitCode: 1, tool, cmd, args, acked: true,
          },
        },
      }))
      return
    }
    set(state => ({
      spawns: {
        ...state.spawns,
        [id]: {
          id,
          runId,
          label,
          status: 'running',
          output: [],
          startedAt: Date.now(),
          tool,
          cmd,
          args,
          ...(rebuild ? { rebuild } : {}),
        },
      },
    }))
    ipc.spawn(runId, cmd, args)
  },

  // Re-fire a finished spawn, reusing the same id (and fresh args, see `rebuild`).
  // Reusing the id means views that key off a fixed id (e.g. the Full Scan
  // button) light back up automatically, and the activity panel swaps the
  // failed record for the fresh running one in place.
  retry: async (id) => {
    const rec = get().spawns[id]
    if (!rec || rec.status === 'running') return
    let args = rec.args
    if (rec.rebuild) {
      try { args = await rec.rebuild() } catch (e) { console.error(`[spawns] ${id}: could not rebuild the prompt, retrying as it was:`, e) }
      // A second click, or the view's own button, may have started it meanwhile.
      if (get().spawns[id]?.runId !== rec.runId) return
    }
    get().start(id, rec.label, rec.cmd, args, rec.rebuild)
  },

  appendOutput: (id, chunk) => {
    const cur = get().spawns[id]
    if (!cur) return
    // Claude spawns produce JSONL — parse + humanize before appending so the
    // panel shows readable progress instead of raw `{"type":"assistant",…}`.
    // node/shell spawns pass through verbatim (already plain text).
    const { lines: linesToAppend, usage, result } = cur.tool === 'claude'
      ? humanizeJsonlLines(id, chunk)
      : { lines: [chunk], usage: undefined, result: undefined }
    if (linesToAppend.length === 0 && !usage && !result) return
    // Watch claude runs for an auth death and raise the global re-login
    // banner. Checked on the lines the run itself says (its text, its result,
    // plain error output), not on the files and pages it reads.
    if (cur.tool === 'claude' && isAuthFailureText(linesToAppend.join('\n'))) {
      useAppStore.getState().flagAuthError('runtime-401')
    }
    set(state => {
      const rec = state.spawns[id]
      if (!rec) return state
      const merged = [...rec.output, ...linesToAppend]
      const capped = merged.length > OUTPUT_CAP
        ? merged.slice(merged.length - OUTPUT_CAP)
        : merged
      return { spawns: { ...state.spawns, [id]: { ...rec, output: capped, ...(usage ? { usage } : {}), ...(result ? { result } : {}) } } }
    })
  },

  finish: (id, exitCode) => {
    // A last line without its newline is still in the buffer; it may be the result.
    if (jsonlLineBuffer[id]) get().appendOutput(id, '\n')
    const last = get().spawns[id]
    if (last?.tool === 'claude' && last.status === 'running' && !last.result && exitCode === 0
      && !last.output.some(l => l.startsWith(PERMISSION_BLOCKED_PREFIX))) {
      get().appendOutput(id, `${RUN_NO_RESULT}\n`)
    }
    // The CLI's own numbers go to the ledger once the process is gone — the
    // result event has long since arrived, so this is a file append, not a
    // request. A run the user stopped, or one that died before its result
    // event, has nothing to record.
    const finished = get().spawns[id]
    if (finished?.usage && finished.status !== 'killed') {
      void recordAppUsage({
        at: Date.now(),
        spawnId: finished.id,
        label: finished.label,
        source: spawnSource(finished.args),
        usage: finished.usage,
      })
    }
    // A worker stopped by its permissions tells the user through Messages; if
    // the agent didn't manage to, post the alert for it (lib/blockedRunNotice).
    // A run that recovered and finished carries no Blocked line, so no alert.
    if (finished && finished.tool === 'claude' && finished.status !== 'killed' && canWriteNow()) {
      const notice = blockedRunNotice(finished)
      if (notice) void ipc.run('node', notice).catch(() => {})
    }
    set(state => {
      const rec = state.spawns[id]
      if (!rec) return state
      // A claude run is done only when its own result says so
      // (lib/spawnFormat.ts › decideFinishStatus), whatever the exit code.
      const { status, warnings } = decideFinishStatus(rec, exitCode)
      return { spawns: { ...state.spawns, [id]: { ...rec, status, exitCode, endedAt: Date.now(), ...(warnings ? { warnings } : {}) } } }
    })
  },

  kill: (id) => {
    const runId = get().spawns[id]?.runId
    set(state => {
      const rec = state.spawns[id]
      if (!rec) return state
      return { spawns: { ...state.spawns, [id]: { ...rec, status: 'killed' } } }
    })
    if (runId) ipc.kill(runId)
  },

  // Mark every currently-failed run as seen. Called when the user opens the
  // Activity tab — clears the sidebar failure badge without losing the rows.
  acknowledgeFailures: () => {
    set(state => {
      let changed = false
      const next: Record<string, SpawnRecord> = {}
      for (const [id, rec] of Object.entries(state.spawns)) {
        if (rec.status === 'error' && !rec.acked) { next[id] = { ...rec, acked: true }; changed = true }
        else next[id] = rec
      }
      return changed ? { spawns: next } : state
    })
  },

  clear: (id) => { set({ spawns: vacate(get().spawns, id) }) },
}))

// Helpers (selectors). These are functions, not hooks — components call them
// inline OR pass into useSpawnsStore(selector).
export const isAnyRunning = (state: SpawnsState): boolean =>
  Object.values(state.spawns).some(s => s.status === 'running')

export const getSpawn = (id: string) =>
  (state: SpawnsState): SpawnRecord | undefined => state.spawns[id]

// Count of failed runs the user hasn't seen yet — drives the sidebar badge.
export const unackedFailureCount = (state: SpawnsState): number =>
  Object.values(state.spawns).filter(s => s.status === 'error' && !s.acked).length

// ─── Failure diagnosis ──────────────────────────────────────────────────────
// Turn a failed run's raw output into a one-line, human-actionable cause so the
// activity panel doesn't make the user scroll a log to figure out what broke.

export function isAuthFailure(rec: SpawnRecord): boolean {
  return rec.status === 'error' && isAuthFailureText(rec.output.join('\n'))
}

export function diagnoseFailure(rec: SpawnRecord): string | null {
  if (rec.status !== 'error') return null
  return diagnoseFailureText(rec.output.join('\n'))
}

// ─── Module-level IPC bridge ────────────────────────────────────────────────
// Wired once at module load. Survives view mount/unmount.

let bridged = false
function ensureBridge() {
  if (bridged) return
  if (typeof window === 'undefined') return  // SSR — defer
  bridged = true
  // Events name the run; only the run a record currently holds may touch it.
  const recordOf = (runId: string) =>
    Object.values(useSpawnsStore.getState().spawns).find(r => r.runId === runId)
  ipc.onSpawnOutput((runId, chunk) => {
    const rec = recordOf(runId)
    if (rec) useSpawnsStore.getState().appendOutput(rec.id, chunk)
  })
  ipc.onSpawnDone((runId, code) => {
    const rec = recordOf(runId)
    if (rec) useSpawnsStore.getState().finish(rec.id, code)
  })
}
ensureBridge()
