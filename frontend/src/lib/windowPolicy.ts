// Small decisions the main process takes about its window and links, kept pure
// so they are testable without Electron.

/** What closing the window does. On macOS it only hides: the app stays alive
 *  there, and the list of running workers lives in the window. Quitting, and
 *  every other platform, closes it. A full-screen window leaves full screen
 *  first, or its empty Space stays behind. */
export function closeAction(s: { platform: string; quitting: boolean; fullScreen: boolean }): 'close' | 'hide' | 'leave-full-screen' {
  if (s.platform !== 'darwin' || s.quitting) return 'close'
  return s.fullScreen ? 'leave-full-screen' : 'hide'
}

/** Only web addresses are handed to the system: never file:, a custom scheme
 *  that starts another app, or something unparseable. */
export function isWebUrl(url: string): boolean {
  try { return ['http:', 'https:'].includes(new URL(url).protocol) } catch { return false }
}

/** Is this a page of the app itself? Packaged: the app:// export. In
 *  development (`devUrl` set) also the dev server, by exact origin. */
export function isAppUrl(url: string, devUrl: string | null): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'app:' || (devUrl !== null && u.origin === new URL(devUrl).origin)
  } catch { return false }
}
