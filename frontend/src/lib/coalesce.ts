/**
 * Runs `load` one at a time. A call during a run asks for one more run after
 * it (however many callers ask), and waits for that one: what it wants to see
 * may have been written after the current run read the files. So a slow earlier
 * load can never finish on top of a newer one.
 */
export function coalesce(load: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let queued: Promise<void> | null = null
  const start = (): Promise<void> => {
    running = load().finally(() => { running = null })
    return running
  }
  return () => {
    if (!running) return start()
    queued ??= running.catch(() => {}).then(() => { queued = null; return start() })
    return queued
  }
}
