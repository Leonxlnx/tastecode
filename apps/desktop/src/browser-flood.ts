/**
 * A Browser page that keeps sending requests (a script fetching in a loop) runs them through the
 * network service the app's own window shares, and the whole app slows down with it: in the
 * w11-browser pass a page at about 600 requests a second made the app window answer about 20 times
 * slower. Every finished or failed request of a Browser page is counted per page; a page above
 * FLOOD_PER_SECOND requests in each of FLOOD_SECONDS seconds in a row is stopped. A dev server's
 * first load (hundreds of modules within a second or two) stays well under that.
 */
export const FLOOD_PER_SECOND = 300
export const FLOOD_SECONDS = 5

type Count = { since: number; n: number; over: number }

export class RequestFlood {
  private readonly counts = new Map<number, Count>()

  constructor(
    private readonly stop: (webContentsId: number) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** One finished or failed request of the page `webContentsId` (none: not a page's). */
  count(webContentsId: number | undefined): void {
    if (typeof webContentsId !== 'number') return
    const now = this.now()
    let count = this.counts.get(webContentsId)
    if (!count) {
      // Pages that went quiet or are gone leave no count behind for long.
      if (this.counts.size >= 64)
        for (const [id, old] of this.counts) if (now - old.since > 10_000) this.counts.delete(id)
      count = { since: now, n: 0, over: 0 }
      this.counts.set(webContentsId, count)
    }
    if (now - count.since >= 1000) {
      // A second (or more, when the page went quiet) is over: was it a flooding one?
      const seconds = Math.floor((now - count.since) / 1000)
      count.over = seconds === 1 && count.n > FLOOD_PER_SECOND ? count.over + 1 : 0
      count.since = now
      count.n = 0
      if (count.over >= FLOOD_SECONDS) {
        this.counts.delete(webContentsId)
        this.stop(webContentsId)
        return
      }
    }
    count.n += 1
  }

  /** The page is gone: its count goes with it. */
  forget(webContentsId: number): void {
    this.counts.delete(webContentsId)
  }
}

type FloodingPage = {
  getType(): string
  isDestroyed(): boolean
  readonly id: number
  readonly hostWebContents: {
    isDestroyed(): boolean
    send(channel: 'harness:browserPageState', message: { guestId: number; state: 'flooded' }): void
  } | null
  forcefullyCrashRenderer(): void
}

/**
 * Stops a Browser page that floods: its window is told first (it shows the page as stopped,
 * with Reload), then the page's process is ended. Only a <webview> page; anything else is left alone.
 */
export function stopFloodingPage(page: FloodingPage | undefined): boolean {
  if (!page || page.isDestroyed() || page.getType() !== 'webview') return false
  const window = page.hostWebContents
  if (window && !window.isDestroyed())
    window.send('harness:browserPageState', { guestId: page.id, state: 'flooded' })
  page.forcefullyCrashRenderer()
  return true
}
