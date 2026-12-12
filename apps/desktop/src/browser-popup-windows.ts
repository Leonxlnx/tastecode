import { BrowserWindow, screen, type WebContents } from 'electron'
import { popupBounds, popupTitle, popupWindowOptions } from './browser-popups.js'
import type { BrowserPopupWindows } from './embedded-browser.js'

/**
 * Pop-up windows for the Browser's pages (rules in browser-popups.ts): a child of the app window
 * that shows the opener, centred on it, its title bar showing the page's origin and nothing the
 * page sets, closed with its opener. `inactive` shows it without taking focus (the off-screen
 * test mode, HARNESS_DESKTOP_OFFSCREEN).
 */
export function createBrowserPopupWindows(
  options: { inactive?: boolean } = {},
): BrowserPopupWindows {
  /** The app window that shows a page: a tab's embedder, or a pop-up's own parent. */
  const appWindowOf = (contents: WebContents): BrowserWindow | undefined => {
    const host = contents.hostWebContents
    const own = host ? BrowserWindow.fromWebContents(host) : BrowserWindow.fromWebContents(contents)
    const window = host ? own : (own?.getParentWindow() ?? own)
    return window && !window.isDestroyed() ? window : undefined
  }

  return {
    options(opener, url, features) {
      const parent = appWindowOf(opener)
      const parentBounds = parent?.getBounds()
      const workArea = parentBounds
        ? screen.getDisplayMatching(parentBounds).workArea
        : screen.getPrimaryDisplay().workArea
      return {
        ...popupWindowOptions(popupBounds(features, parentBounds, workArea), popupTitle(url)),
        ...(parent ? { parent } : {}),
      }
    },
    created(window, opener) {
      window.removeMenu()
      const keepTitle = (url: string) => {
        if (!window.isDestroyed()) window.setTitle(popupTitle(url))
      }
      keepTitle(window.webContents.getURL())
      window.on('page-title-updated', (event) => event.preventDefault())
      window.webContents.on('did-navigate', (_event, url) => keepTitle(url))
      window.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame) keepTitle(url)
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
  }
}
