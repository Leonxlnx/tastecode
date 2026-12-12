import { BrowserWindow, screen, type WebContents } from 'electron'
import {
  POPUP_MAX_SIZE,
  POPUP_MIN_SIZE,
  popupBounds,
  popupMinWidth,
  popupTitle,
  popupWindowOptions,
} from './browser-popups.js'
import type { BrowserPopupWindows } from './embedded-browser.js'

/**
 * Pop-up windows for the Browser's pages (rules in browser-popups.ts): a child of the app window
 * that shows the opener, centred on it, its title bar showing where the page is (the end of the
 * host always visible) and nothing the page sets, closed with its opener. `inactive` shows it
 * without taking focus (the off-screen test mode, HARNESS_DESKTOP_OFFSCREEN).
 */
export function createBrowserPopupWindows(
  options: { inactive?: boolean } = {},
): BrowserPopupWindows {
  /** The pop-up windows this made: only these count as a pop-up's window below. */
  const made = new WeakSet<BrowserWindow>()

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

  return {
    options(opener, url, features) {
      const parent = appWindowOf(opener)
      const { area, width } = widest(parent)
      // A site whose name can't be shown in the widest window opens no window (it loads in
      // the page instead): its title would cut off the part that says which site it is.
      const least = popupMinWidth(url)
      if (least > width) return undefined
      const bounds = popupBounds(features, parent?.getBounds(), area, least)
      return {
        ...popupWindowOptions(bounds, popupTitle(url, bounds.width)),
        minWidth: Math.max(POPUP_MIN_SIZE.width, least),
        ...(parent ? { parent } : {}),
      }
    },
    created(window, opener) {
      made.add(window)
      window.removeMenu()
      // The title follows where the page is and how wide the window is; on another site the
      // window first widens to fit that site's name, or closes when no window could.
      const keepTitle = () => {
        if (window.isDestroyed()) return
        const url = window.webContents.getURL()
        // Nothing committed yet: the title the window was made with stays.
        if (!url) return
        const least = Math.max(POPUP_MIN_SIZE.width, popupMinWidth(url))
        const [width, height] = window.getSize() as [number, number]
        const [, minHeight] = window.getMinimumSize() as [number, number]
        if (least > widest(window.getParentWindow() ?? undefined).width) {
          window.close()
          return
        }
        window.setMinimumSize(least, minHeight)
        if (width < least) window.setSize(least, height)
        window.setTitle(popupTitle(url, Math.max(width, least)))
      }
      keepTitle()
      window.on('page-title-updated', (event) => event.preventDefault())
      window.on('resize', keepTitle)
      window.webContents.on('did-navigate', keepTitle)
      window.webContents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
        if (isMainFrame) keepTitle()
      })
      // Closed with the tab that opened it (Electron also closes it with the app window).
      const close = () => {
        if (!window.isDestroyed()) window.close()
      }
      opener.once('destroyed', close)
      window.once('closed', () => opener.removeListener('destroyed', close))
      window.once('ready-to-show', () => {
        if (window.isDestroyed()) return
        if (options.inactive) window.showInactive()
        else window.show()
      })
    },
    embedder(contents) {
      const own = BrowserWindow.fromWebContents(contents)
      if (!own || !made.has(own)) return undefined
      return appWindowOf(contents)?.webContents
    },
  }
}
