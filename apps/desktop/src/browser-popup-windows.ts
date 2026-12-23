import {
  BrowserWindow,
  screen,
  type BrowserWindowConstructorOptions,
  type WebContents,
} from 'electron'
import {
  POPUP_EMPTY_MS,
  POPUP_MAX_SIZE,
  POPUP_MIN_SIZE,
  popupBounds,
  popupMinWidth,
  popupTitle,
  popupWindowOptions,
  popupWindowProblem,
} from './browser-popups.js'
import { handlePopupShortcuts } from './browser-shortcuts.js'
import type { BrowserPopupWindows } from './embedded-browser.js'

/**
 * Pop-up windows for the Browser's pages (rules in browser-popups.ts): a child of the app window
 * that shows the opener, centred on it, built only from our own options, its title bar showing
 * the site whose content it displays (the end of the host always visible) and nothing the page
 * sets, closed with its opener. `inactive` shows it without taking focus (the off-screen test
 * mode, HARNESS_DESKTOP_OFFSCREEN); `platform` is the system's unless a test names another.
 */
export function createBrowserPopupWindows(
  options: { inactive?: boolean; platform?: NodeJS.Platform } = {},
): BrowserPopupWindows & {
  /** Destroys the open pop-ups shown by `parent` (all of them without one); their pages
      cannot keep them open. */
  closeAll(parent?: BrowserWindow): void
} {
  /** The pop-up windows this made: only these count as a pop-up's window below. */
  const made = new WeakSet<BrowserWindow>()
  /** Those still open. */
  const open = new Set<BrowserWindow>()
  /** Every close of ours: a page's beforeunload cannot cancel a destroy. */
  const destroy = (window: BrowserWindow) => {
    if (!window.isDestroyed()) window.destroy()
  }

  /** The app window that shows a page: a tab's embedder, or a pop-up's own parent. */
  const appWindowOf = (contents: WebContents): BrowserWindow | undefined => {
    const host = contents.hostWebContents
    const own = host ? BrowserWindow.fromWebContents(host) : BrowserWindow.fromWebContents(contents)
    const window = host ? own : (own?.getParentWindow() ?? own)
    return window && !window.isDestroyed() ? window : undefined
  }
  /** The widest a pop-up may be next to this window. */
  const widest = (parent: BrowserWindow | undefined) => {
    const area = parent
      ? screen.getDisplayMatching(parent.getBounds()).workArea
      : screen.getPrimaryDisplay().workArea
    return { area, width: Math.min(POPUP_MAX_SIZE.width, area.width) }
  }
  /** The document the opener's main frame shows (its site is the pop-up's first title). */
  const openerUrl = (opener: WebContents) => opener.mainFrame?.url ?? ''
  const isBlank = (url: string) => /^about:blank(?:[?#]|$)/.test(url)
  /** An empty document belongs to the site that opened or wrote it, which its origin names. */
  const siteOf = (contents: WebContents, url: string) =>
    isBlank(url) ? (contents.mainFrame?.origin ?? '') : url

  return {
    options(opener, url, features) {
      const parent = appWindowOf(opener)
      const { area, width } = widest(parent)
      // Until the pop-up commits its own page its title names the opener's site (the opener
      // can write into its first, empty document), then the pop-up's own: the window must fit
      // both. A site whose name can't be shown in the widest window opens no window (it loads
      // in the page instead): its title would cut off the part that says which site it is.
      const shown = openerUrl(opener)
      const title = popupTitle(shown)
      const least = Math.max(popupMinWidth(url), popupMinWidth(shown))
      if (!title || least > width) return undefined
      const bounds = popupBounds(features, parent?.getBounds(), area, least)
      return {
        ...popupWindowOptions(bounds, popupTitle(shown, bounds.width), least),
        ...(parent ? { parent } : {}),
      }
    },
    create(windowOptions: BrowserWindowConstructorOptions, contents: WebContents) {
      // Electron's own guest-window code passes the page this way; its typings leave it out.
      const window = new BrowserWindow({
        ...windowOptions,
        webContents: contents,
      } as BrowserWindowConstructorOptions)
      made.add(window)
      open.add(window)
      window.once('closed', () => open.delete(window))
      // A page's beforeunload can veto closing a window (tabs are webview pages, which Electron
      // never asks): here it is ignored from the start, so the user's close button, our own
      // closes and the app's quit always go through. preventDefault on this event is Electron's
      // "ignore the beforeunload handler and unload anyway".
      contents.on('will-prevent-unload', (event) => event.preventDefault())
      return window
    },
    closeAll(parent) {
      for (const window of open) {
        if (window.isDestroyed()) open.delete(window)
        else if (!parent || window.getParentWindow() === parent) destroy(window)
      }
    },
    problem(window) {
      const bounds = window.getBounds()
      const onScreen = screen
        .getAllDisplays()
        .some(
          ({ bounds: area }) =>
            bounds.x < area.x + area.width &&
            bounds.x + bounds.width > area.x &&
            bounds.y < area.y + area.height &&
            bounds.y + bounds.height > area.y,
        )
      return popupWindowProblem(window, process.platform, onScreen)
    },
    created(window, opener) {
      window.removeMenu()
      // The site whose content the window shows: the opener's until the pop-up commits a
      // document of its own (the opener may have written into the first, empty one), then each
      // committed main-frame document's. Never the address it was asked to load.
      let shown = openerUrl(opener)
      // The title follows that site and how wide the window is; on another site the window
      // first widens to fit that site's name, or closes when no window could (or when what it
      // shows has no site to name).
      const keepTitle = () => {
        if (window.isDestroyed()) return
        const title = popupTitle(shown)
        const least = Math.max(POPUP_MIN_SIZE.width, popupMinWidth(shown))
        const [width, height] = window.getSize() as [number, number]
        const [, minHeight] = window.getMinimumSize() as [number, number]
        if (!title || least > widest(window.getParentWindow() ?? undefined).width) {
          destroy(window)
          return
        }
        window.setMinimumSize(least, minHeight)
        if (width < least) window.setSize(least, height)
        window.setTitle(popupTitle(shown, Math.max(width, least)))
      }
      keepTitle()
      window.on('page-title-updated', (event) => event.preventDefault())
      window.on('resize', keepTitle)
      let shownOnce = false
      const show = () => {
        if (shownOnce || window.isDestroyed()) return
        shownOnce = true
        if (options.inactive) window.showInactive()
        else window.show()
      }
      window.once('ready-to-show', show)
      // Opened empty and still so after a while: no address came and nothing was written into it.
      let waiting: NodeJS.Timeout | undefined
      const closeEmpty = async () => {
        if (window.isDestroyed() || window.webContents.isLoadingMainFrame()) return
        const empty = await window.webContents
          .executeJavaScript('!document.body?.hasChildNodes()')
          .catch(() => false)
        if (empty === true) destroy(window)
      }
      window.webContents.on('did-navigate', (_event, url) => {
        shown = siteOf(window.webContents, url)
        keepTitle()
        clearTimeout(waiting)
        if (!isBlank(url)) return
        // Never ready to show while its opener writes into it and leaves the document open.
        show()
        waiting = setTimeout(() => void closeEmpty(), POPUP_EMPTY_MS)
      })
      window.once('closed', () => clearTimeout(waiting))
      window.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (!isMainFrame) return
        shown = siteOf(window.webContents, url)
        keepTitle()
      })
      // The page's window.moveTo / resizeTo / resizeBy: its size was set when it opened; where
      // the window is and how big it gets afterwards is the user's.
      window.webContents.on('content-bounds-updated', (event) => event.preventDefault())
      // Closed with the tab that opened it (and by main.ts with the app window).
      const close = () => destroy(window)
      // Its Browser keys (Ctrl+W, reload, back, forward) act on this window and its page only
      // (Windows and Linux; macOS as before, see handlePopupShortcuts).
      handlePopupShortcuts(window.webContents, window, close, options.platform)
      opener.once('destroyed', close)
      window.once('closed', () => opener.removeListener('destroyed', close))
    },
    embedder(contents) {
      const own = BrowserWindow.fromWebContents(contents)
      if (!own || !made.has(own)) return undefined
      return appWindowOf(contents)?.webContents
    },
  }
}
