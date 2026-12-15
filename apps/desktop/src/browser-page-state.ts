/**
 * How an in-app Browser page is doing beyond what its <webview> element reports. Chromium tells
 * main when a page stops answering (a busy loop, noticed once the user clicks or types in it) and
 * when it answers again; the <webview> element never hears either. Main passes both on to the
 * window that shows the page. A page that does not answer cannot be reloaded by asking it to (the
 * reload waits for the busy page), so Reload on such a page ends its process first and then loads
 * it again, as Chromium's own "page unresponsive" choice does.
 */

export const BROWSER_PAGE_STATES = ['unresponsive', 'responsive'] as const
/** Every state a window hears of: also 'flooded', a page main stopped (browser-flood.ts). */
const HEARD = ['unresponsive', 'responsive', 'flooded'] as const
export type BrowserPageState = (typeof HEARD)[number]
export type BrowserPageStateMessage = { guestId: number; state: BrowserPageState }

const states = new Set<string>(HEARD)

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
  on(event: BrowserPageState, listener: () => void): unknown
}

type BrowserEmbedder = {
  isDestroyed(): boolean
  send(channel: 'harness:browserPageState', message: BrowserPageStateMessage): void
}

/** Tells the window that shows `guest` when its page stops answering and when it answers again. */
export function forwardBrowserPageState(guest: BrowserGuest, embedder: BrowserEmbedder): void {
  for (const state of BROWSER_PAGE_STATES)
    guest.on(state, () => {
      if (!embedder.isDestroyed())
        embedder.send('harness:browserPageState', { guestId: guest.id, state })
    })
}

type RestartablePage = {
  getType(): string
  readonly hostWebContents: unknown
  isDestroyed(): boolean
  isCrashed(): boolean
  forcefullyCrashRenderer(): void
  reload(): void
}

/**
 * Loads a Browser page again in a new process: one that crashed, or one that does not answer
 * (its process is ended first). Only a <webview> page shown by the window that asks; anything
 * else is left alone and answers false.
 */
export function restartBrowserPage(page: RestartablePage | undefined, asker: unknown): boolean {
  if (!page || page.isDestroyed() || page.getType() !== 'webview') return false
  if (page.hostWebContents !== asker) return false
  if (!page.isCrashed()) page.forcefullyCrashRenderer()
  page.reload()
  return true
}
