// Watch a few files by polling their stat, and call back once per burst of
// changes. For the logs the SQLite watcher does not mirror (scan history,
// hidden and discarded listings, the status log, application context): the
// renderer reads them whole, so it only needs to know that something moved.
// A scan appends to its history many times, hence the quiet time, with a
// ceiling so a long scan still shows up while it runs. Polling follows
// symlinks, atomic replaces and files that don't exist yet.

import fs from 'fs'

export function watchFiles(
  files: string[],
  onChange: () => void,
  { interval = 2000, quietMs = 1500, maxMs = 20_000 }: { interval?: number; quietMs?: number; maxMs?: number } = {},
): () => void {
  let timer: NodeJS.Timeout | null = null
  let firstAt = 0
  const fire = () => { timer = null; onChange() }
  const listener = (cur: fs.Stats, prev: fs.Stats) => {
    if (cur.mtimeMs === prev.mtimeMs && cur.size === prev.size) return
    const now = Date.now()
    if (timer) clearTimeout(timer)
    else firstAt = now
    timer = setTimeout(fire, Math.max(0, Math.min(quietMs, firstAt + maxMs - now)))
  }
  for (const f of files) fs.watchFile(f, { interval }, listener)
  return () => {
    if (timer) clearTimeout(timer)
    for (const f of files) fs.unwatchFile(f, listener)
  }
}
