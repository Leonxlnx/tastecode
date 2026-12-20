/**
 * How an in-app Browser page is doing beyond what its <webview> element reports. Chromium tells
 * main when a page stops answering (a busy loop, noticed once the user clicks or types in it) and
 * when it answers again; the <webview> element never hears either. Main passes both on to the
 * window that shows the page. A page that does not answer cannot be reloaded by asking it to (the
 * reload waits for the busy page), so Reload on such a page ends its process first and then loads
 * it again, as Chromium's own "page unresponsive" choice does.
 *
 * Main also says when a page floods its console so hard that it is slowed down or ended
 * (browser-console.ts), at the moment it happens: the window remembers that page's address, so
 * that the page does not load again by itself at the next start (it froze the window for 9-15 s
 * at every start while it did, w12-lockout).
 */

/** What Chromium tells main about a page, passed on as it is. */
const CHROMIUM_STATES = ['unresponsive', 'responsive'] as const
export const BROWSER_PAGE_STATES = [...CHROMIUM_STATES, 'flooded'] as const
export type BrowserPageState = (typeof BROWSER_PAGE_STATES)[number]
export type BrowserPageStateMessage = { guestId: number; state: BrowserPageState }

const states = new Set<string>(BROWSER_PAGE_STATES)

export function isBrowserPageStateMessage(value: unknown): value is BrowserPageStateMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  const { guestId, state } = value as Record<string, unknown>
  return (
    keys.length === 2 &&
    Number.isSafeInteger(guestId) &&
    (guestId as number) > 0 &&
    typeof state === 'string' &&
    states.has(state)
  )
}

type BrowserGuest = {
  readonly id: number
  on(event: (typeof CHROMIUM_STATES)[number], listener: () => void): unknown
}

export type BrowserEmbedder = {
  isDestroyed(): boolean
  send(channel: 'harness:browserPageState', message: BrowserPageStateMessage): void
}

/** Tells the window that shows `guest` when its page stops answering and when it answers again. */
export function forwardBrowserPageState(guest: BrowserGuest, embedder: BrowserEmbedder): void {
  for (const state of CHROMIUM_STATES)
    guest.on(state, () => {
      if (!embedder.isDestroyed())
        embedder.send('harness:browserPageState', { guestId: guest.id, state })
    })
}

/** Tells the window that shows `guest` that its page flooded its console (it is slowed down or ended). */
export function tellBrowserPageFlooded(
  guest: { readonly id: number },
  embedder: BrowserEmbedder,
): void {
  if (!embedder.isDestroyed())
    embedder.send('harness:browserPageState', { guestId: guest.id, state: 'flooded' })
}

type RestartablePage = {
  getType(): string
  readonly hostWebContents: unknown
  isDestroyed(): boolean
  isCrashed(): boolean
  forcefullyCrashRenderer(): void
  reload(): void
  once(event: 'render-process-gone', listener: () => void): unknown
  removeListener(event: 'render-process-gone', listener: () => void): unknown
}

/** How long a page that doesn't answer gets to go before it is loaded again anyway. */
export const RESTART_WAIT_MS = 3000

/**
 * Loads a Browser page again in a new process: one that crashed, or one that does not answer
 * (its process is ended first). Only a <webview> page shown by the window that asks; anything
 * else is left alone and answers false.
 */
export function restartBrowserPage(
  page: RestartablePage | undefined,
  asker: unknown,
  wait: (fn: () => void, ms: number) => unknown = setTimeout,
): boolean {
  if (!page || page.isDestroyed() || page.getType() !== 'webview') return false
  if (page.hostWebContents !== asker) return false
  if (page.isCrashed()) {
    page.reload()
    return true
  }
  // The process ends after forcefullyCrashRenderer returns: a reload asked at once starts in the
  // process that is going and goes with it, which left the page grey and without a word. The
  // reload waits for the process to be gone (or, should that never be said, a few seconds).
  let done = false
  const load = () => {
    if (done) return
    done = true
    page.removeListener('render-process-gone', load)
    if (!page.isDestroyed()) page.reload()
  }
  page.once('render-process-gone', load)
  page.forcefullyCrashRenderer()
  wait(load, RESTART_WAIT_MS)
  return true
}
