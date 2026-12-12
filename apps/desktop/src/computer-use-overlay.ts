/**
 * Over every app while an agent uses the computer (TasteCode's computer tools): a small pill at
 * the top of the main display that says so and how to stop it, and a key that stops it from
 * anywhere. The chat's own row has Stop too, but the agent works in other apps, and the window
 * is often behind them.
 *
 * The pill never takes a click or the keyboard focus (the agent's clicks land in the app under
 * it, as on the picture it saw) and is left out of screen captures, so the agent's screenshots
 * show the desktop as it is. The key works while any chat uses the computer and is given back
 * when none does. Only the main window's page reports; it hides the pill when it goes.
 */
import type { Rectangle } from 'electron'

/** Stops every chat's use of the computer. Not one Windows or common apps use. */
export const COMPUTER_USE_STOP_KEY = 'Control+Alt+Escape'
/** How the key is written on the pill. */
export const COMPUTER_USE_STOP_LABEL = 'Ctrl+Alt+Esc'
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
  /** The same without the key, for when it could not be registered. */
  wordsWithoutKey: string
  log(line: string): void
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

  update(using: boolean): void {
    if (using === this.#using) return
    this.#using = using
    if (using) {
      // The key first: the pill names it only when it works.
      if (!this.#key) {
        this.#key = this.#deps.registerKey(COMPUTER_USE_STOP_KEY, () => this.#deps.onStop())
        if (!this.#key)
          this.#deps.log(`could not register ${COMPUTER_USE_STOP_KEY}; another app may hold it`)
      }
      const words = this.#key ? this.#deps.words : this.#deps.wordsWithoutKey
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
    } else {
      if (this.#window && !this.#window.isDestroyed()) this.#window.hide()
      this.#releaseKey()
    }
  }

  dispose(): void {
    this.#using = false
    this.#releaseKey()
    if (this.#window && !this.#window.isDestroyed()) this.#window.destroy()
    this.#window = undefined
  }

  #releaseKey(): void {
    if (!this.#key) return
    this.#key = false
    this.#deps.unregisterKey(COMPUTER_USE_STOP_KEY)
  }
}
