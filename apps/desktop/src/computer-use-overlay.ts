/**
 * Over every app while an agent uses the computer (TasteCode's computer tools): a small pill at
 * the top of the main display that says so and how to stop it, and a key that stops it from
 * anywhere. The chat's own row has Stop too, but the agent works in other apps, and the window
 * is often behind them.
 *
 * The pill never takes a click or the keyboard focus (the agent's clicks land in the app under
 * it, as on the picture it saw) and is left out of screen captures, so the agent's screenshots
 * show the desktop as it is. While the pill is up the app's own windows are left out of
 * captures too, so those screenshots never carry the person's other chats. The key works while any chat uses the computer and is given back
 * when none does. The server tells this process directly when the computer comes into use and
 * when it is free again (server-supervisor.ts), not the window's page, and acts only once this
 * process answers that the pill is up.
 */
import type { Rectangle } from 'electron'
import { COMPUTER_USE_STOP_KEY } from '@harness/contracts/computer-stop-key'

/** The key and how the pill writes it; the settings and the chat name it the same way. */
export {
  COMPUTER_USE_STOP_KEY,
  COMPUTER_USE_STOP_LABEL,
} from '@harness/contracts/computer-stop-key'
export const OVERLAY_SIZE = { width: 360, height: 34 } as const
/** An opaque window: a transparent one loses resizing and redraws on Windows. */
export const OVERLAY_BACKGROUND = '#181818'
/** Gap between the top of the work area and the pill. */
const OVERLAY_TOP = 8

/** Top centre of the main display's work area. */
export function overlayBounds(workArea: Rectangle): Rectangle {
  return {
    x: Math.round(workArea.x + (workArea.width - OVERLAY_SIZE.width) / 2),
    y: workArea.y + OVERLAY_TOP,
    width: OVERLAY_SIZE.width,
    height: OVERLAY_SIZE.height,
  }
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** The pill's page: its words and nothing it runs or loads. */
export function overlayPage(words: string): string {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
html,body{margin:0;height:100%;background:${OVERLAY_BACKGROUND};overflow:hidden;-webkit-user-select:none;user-select:none;cursor:default}
body{display:flex;align-items:center;justify-content:center;font:500 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif}
div{display:flex;align-items:center;gap:8px;padding:0 14px;color:#fff;white-space:nowrap}
i{width:7px;height:7px;border-radius:50%;background:#fff}
</style></head><body><div><i></i>${escapeHtml(words)}</div></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/** The parts of a BrowserWindow the pill uses, so it can be tested without Electron. */
export type OverlayWindow = {
  showInactive(): void
  hide(): void
  destroy(): void
  isDestroyed(): boolean
  setBounds(bounds: Rectangle): void
}

export type ComputerUseOverlayDeps = {
  /** A click-through, unfocusable, always-on-top window left out of captures, showing `page`. */
  createWindow(bounds: Rectangle, page: string): OverlayWindow
  /** The main display's work area now. */
  workArea(): Rectangle
  registerKey(accelerator: string, onPress: () => void): boolean
  unregisterKey(accelerator: string): void
  /** The key was pressed: stop every chat's use of the computer. */
  onStop(): void
  /** The pill's words, naming the key. */
  words: string
  log(line: string): void
  /**
   * Leaves the app's own windows out of screen captures (true) or puts them back (false). The
   * agent cannot act on them anyway, and its screenshots go to its provider: they must not
   * carry the person's other chats.
   */
  shieldWindows?(shielded: boolean): void
}

/**
 * The main window's close button. On Windows (and macOS) it only hides the window, and then
 * nobody sees the chat's Stop: computer use stops, as at Stop, whether the window hides or
 * closes. Minimizing is not a close and leaves it running.
 */
export function closeMainWindow(
  hideOnClose: boolean,
  event: { preventDefault(): void },
  window: { hide(): void },
  stopComputerUse: () => void,
): void {
  stopComputerUse()
  if (!hideOnClose) return
  event.preventDefault()
  window.hide()
}

export class ComputerUseOverlay {
  #deps: ComputerUseOverlayDeps
  #window: OverlayWindow | undefined
  /** The words the pill's page shows now. */
  #shownWords: string | undefined
  #using = false
  #key = false

  constructor(deps: ComputerUseOverlayDeps) {
    this.#deps = deps
  }

  get shown(): boolean {
    return this.#using
  }

  /**
   * Shows or hides the pill and the key. Returns whether the pill is up now: the server acts
   * on the computer only once it is. The pill takes no click, so the key is its only Stop:
   * without the key there is no pill and the answer is no, and the server does nothing. The
   * next notice that the computer comes into use tries the key again.
   */
  update(using: boolean): boolean {
    if (using === this.#using && (!using || this.#pillUp())) return this.#pillUp()
    this.#using = using
    if (using) {
      if (!this.#key) {
        this.#key = this.#deps.registerKey(COMPUTER_USE_STOP_KEY, () => this.#deps.onStop())
        if (!this.#key) {
          this.#deps.log(
            `could not register ${COMPUTER_USE_STOP_KEY}; another app may hold it, so no agent may use the computer`,
          )
          this.#using = false
          if (this.#window && !this.#window.isDestroyed()) this.#window.hide()
          return false
        }
      }
      const words = this.#deps.words
      try {
        // Before the pill says yes: the server's first action may be a screenshot.
        this.#shield(true)
        const bounds = overlayBounds(this.#deps.workArea())
        if (this.#window && !this.#window.isDestroyed() && this.#shownWords !== words) {
          this.#window.destroy()
        }
        if (!this.#window || this.#window.isDestroyed()) {
          this.#window = this.#deps.createWindow(bounds, overlayPage(words))
          this.#shownWords = words
        } else {
          this.#window.setBounds(bounds)
        }
        this.#window.showInactive()
      } catch (error) {
        this.#deps.log(`could not show the computer-use pill: ${String(error)}`)
        this.#shield(false)
        return false
      }
      return this.#pillUp()
    }
    if (this.#window && !this.#window.isDestroyed()) this.#window.hide()
    this.#releaseKey()
    this.#shield(false)
    return false
  }

  #pillUp(): boolean {
    return this.#using && this.#window !== undefined && !this.#window.isDestroyed()
  }

  dispose(): void {
    this.#using = false
    this.#releaseKey()
    if (this.#window && !this.#window.isDestroyed()) this.#window.destroy()
    this.#window = undefined
    this.#shield(false)
  }

  /** A window that cannot be shielded must not keep the pill (and so the agent) waiting. */
  #shield(shielded: boolean): void {
    if (!this.#deps.shieldWindows) return
    try {
      this.#deps.shieldWindows(shielded)
    } catch (error) {
      this.#deps.log(
        `could not ${shielded ? 'hide' : 'show'} the app's windows in captures: ${String(error)}`,
      )
    }
  }

  #releaseKey(): void {
    if (!this.#key) return
    this.#key = false
    this.#deps.unregisterKey(COMPUTER_USE_STOP_KEY)
  }
}
