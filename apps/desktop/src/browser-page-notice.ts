/**
 * What the Browser's rules did with a page, said to the window that shows it: its <webview>
 * element never hears any of it, so the Browser could only fall silent. Kept free of Electron's
 * main-process modules: the sandboxed preload checks every message with this.
 *
 * - 'refused': the page wanted to go to `url` (a link, a redirect, a new window), which the
 *   Browser does not open (only https, and http on this computer).
 * - 'download': loading `url` gave a file, which is being saved; the page stays as it was. The
 *   load ends in the same error as a refused one, so only main can tell the two apart.
 * - 'unsaved': the page asks before it is left (unsaved changes) and was kept up. `url` is where
 *   the page itself was going, '' when that can't be known (a form, a button).
 */
export const BROWSER_PAGE_NOTICES = ['refused', 'download', 'unsaved'] as const
export type BrowserPageNotice = (typeof BROWSER_PAGE_NOTICES)[number]
export type BrowserPageNoticeMessage = { guestId: number; notice: BrowserPageNotice; url: string }

/** The longest address passed on: the window only shows it or opens it again. */
const MOST_URL = 8_192

const notices = new Set<string>(BROWSER_PAGE_NOTICES)

export function isBrowserPageNoticeMessage(value: unknown): value is BrowserPageNoticeMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { guestId, notice, url } = value as Record<string, unknown>
  return (
    Object.keys(value).length === 3 &&
    Number.isSafeInteger(guestId) &&
    (guestId as number) > 0 &&
    typeof notice === 'string' &&
    notices.has(notice) &&
    typeof url === 'string' &&
    url.length <= MOST_URL
  )
}

type NoticedPage = {
  readonly id: number
  /** The window that shows a tab's page; none for a pop-up window's. */
  readonly hostWebContents?: {
    isDestroyed(): boolean
    send(channel: 'harness:browserPageNotice', message: BrowserPageNoticeMessage): void
  } | null
}

/** Tells the window that shows `page` what happened to it; an address too long goes without. */
export function tellBrowserPage(page: NoticedPage, notice: BrowserPageNotice, url: string): void {
  const host = page.hostWebContents
  if (!host || host.isDestroyed()) return
  host.send('harness:browserPageNotice', {
    guestId: page.id,
    notice,
    url: url.length <= MOST_URL ? url : '',
  })
}
