// The processes behind `shell:spawn` / `shell:kill`, main-process side. Kept
// out of electron/main.ts so it runs under the test suite with real processes.
//
//   - One run per id. Once an id is taken by a newer run, nothing the older
//     process says or does reaches the renderer any more.
//   - Every process leads its own group (macOS/Linux), so stopping a worker
//     also stops the scripts it started: SIGTERM to the group, then SIGKILL
//     to whatever is left after a few seconds.
//   - A run always ends with exactly one `done`. Killed by a signal, a process
//     has no exit code: that is reported as -1, never as 0.

import { spawn, type ChildProcess } from 'child_process'

export interface SpawnRunnerSink {
  output: (id: string, chunk: string) => void
  done: (id: string, code: number) => void
}

export interface SpawnRun {
  readonly id: string
  proc?: ChildProcess
  /** Stop was asked for (possibly before the process existed). */
  stopped: boolean
  ended: boolean
}

export const STOP_GRACE_MS = 4000
const POLL_MS = 50
const POSIX = process.platform !== 'win32'

/** Signal a process and everything in its group. False when nothing is left:
 *  ESRCH, or EPERM, which macOS answers for a group of unreaped zombies. */
export function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try { return process.kill(POSIX ? -pid : pid, signal) } catch { return false }
}

/** SIGTERM the group, SIGKILL what survives `graceMs`. Resolves when it is gone. */
export async function stopGroup(pid: number, graceMs = STOP_GRACE_MS): Promise<void> {
  if (!signalGroup(pid, 'SIGTERM')) return
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, POLL_MS))
    if (!signalGroup(pid, 0)) return
  }
  signalGroup(pid, 'SIGKILL')
}

/** Pass on whole lines only, so stdout and stderr can't cut into each other's
 *  lines (a split JSON event would lose the run's result). */
function lineRelay(emit: (text: string) => void) {
  let rest = ''
  return {
    push(chunk: string) {
      const cut = (rest + chunk).lastIndexOf('\n') + 1
      const all = rest + chunk
      rest = all.slice(cut)
      if (cut > 0) emit(all.slice(0, cut))
    },
    end() { if (rest) emit(`${rest}\n`); rest = '' },
  }
}

export function createSpawnRunner(sink: SpawnRunnerSink) {
  const runs = new Map<string, SpawnRun>()
  const stopping = new Set<Promise<void>>()
  const current = (run: SpawnRun) => runs.get(run.id) === run

  const say = (run: SpawnRun, text: string) => { if (current(run)) sink.output(run.id, text) }

  const end = (run: SpawnRun, code: number) => {
    if (run.ended) return
    run.ended = true
    if (!current(run)) return
    runs.delete(run.id)
    sink.done(run.id, code)
  }

  const stopRun = (run: SpawnRun, graceMs?: number) => {
    run.stopped = true
    if (!run.proc?.pid || run.ended) return
    const p = stopGroup(run.proc.pid, graceMs)
    stopping.add(p)
    void p.finally(() => stopping.delete(p))
  }

  return {
    /** Take the id, before any async preparation, so a Stop in between counts.
     *  A run still going under the same id is stopped: nothing can show it. */
    open(id: string): SpawnRun {
      const old = runs.get(id)
      const run: SpawnRun = { id, stopped: false, ended: false }
      runs.set(id, run)
      if (old) stopRun(old)
      return run
    },

    /** End a run that never got a process, saying why. */
    refuse(run: SpawnRun, text: string, code = 1) {
      say(run, text)
      end(run, code)
    },

    launch(run: SpawnRun, cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) {
      if (run.stopped || !current(run)) { end(run, -1); return }
      // stdin closed: `claude -p` otherwise waits 3s for it and warns.
      const proc = spawn(cmd, args, { ...opts, shell: false, detached: POSIX, stdio: ['ignore', 'pipe', 'pipe'] })
      run.proc = proc
      const relays = [proc.stdout, proc.stderr].map(stream => {
        stream.setEncoding('utf8')
        const relay = lineRelay(text => say(run, text))
        // Only claude's stream is parsed by line; a script's text goes through
        // as it comes, so a progress line without a newline still shows.
        stream.on('data', (chunk: string) => { if (cmd === 'claude') relay.push(chunk); else say(run, chunk) })
        return relay
      })
      proc.on('error', (err: Error) => {
        say(run, `❌ Spawn error: ${err.message}\n`)
        if (!proc.pid) end(run, -1)
      })
      proc.on('close', (code, signal) => {
        for (const relay of relays) relay.end()
        if (signal && !run.stopped) say(run, `× The process was killed (${signal})\n`)
        end(run, code ?? -1)
      })
    },

    /** Stop a run and what it started. Its `done` follows when it is gone. */
    stop(id: string) {
      const run = runs.get(id)
      if (run) stopRun(run)
    },

    /** Stop everything (app quit); resolves when the processes are gone. */
    async stopAll(graceMs = STOP_GRACE_MS): Promise<void> {
      for (const run of runs.values()) stopRun(run, graceMs)
      await Promise.all(stopping)
    },
  }
}
