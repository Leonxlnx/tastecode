import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'

/**
 * The rules for a page's pop-up ("Sign in with ..." in pop-up mode): window.open with a size,
 * which Chromium reports as the 'new-window' disposition. It opens as a small child window of the
 * app, in the opener's session with the opener relationship intact (window.opener, postMessage,
 * window.close), sandboxed, without Node and without a preload. Only after a real input on the
 * opener: one pop-up per input, within the time Chromium keeps a user activation. Everything
 * else a page opens loads in its own tab, as before.
 */

/** Chromium's transient user activation lasts five seconds. */
export const POPUP_GESTURE_MS = 5_000
export const POPUP_DEFAULT_SIZE = { width: 500, height: 600 }
export const POPUP_MIN_SIZE = { width: 320, height: 240 }
export const POPUP_MAX_SIZE = { width: 1000, height: 900 }

/** Input events that give a page a user activation (Chromium: key down, mouse down, tap). */
const ACTIVATING_INPUT = new Set(['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart', 'gestureTap'])

export function isActivatingInput(type: unknown): boolean {
  return typeof type === 'string' && ACTIVATING_INPUT.has(type)
}

/** A request for a pop-up window rather than a tab (a link's target=_blank is a tab). */
export function isPopupRequest(disposition: unknown): boolean {
  return disposition === 'new-window'
}

/**
 * One pop-up per user input on the opener, within POPUP_GESTURE_MS of it; a page's own timers
 * or a script without an input open none.
 */
export class PopupGate {
  #input: number | undefined
  noteInput(now: number): void {
    this.#input = now
  }
  take(now: number): boolean {
    const input = this.#input
    if (input === undefined || now - input > POPUP_GESTURE_MS || now < input) return false
    this.#input = undefined
    return true
  }
}

/** The size window.open asked for (width/height or innerWidth/innerHeight), if any. */
export type PopupSize = { width?: number; height?: number }

export function popupFeatures(features: unknown): PopupSize {
  const asked: PopupSize = {}
  if (typeof features !== 'string') return asked
  for (const part of features.split(',')) {
    const [rawKey, rawValue] = part.split('=')
    const key = rawKey?.trim().toLowerCase()
    const value = Number.parseInt(rawValue?.trim() ?? '', 10)
    if (!Number.isFinite(value)) continue
    if (key === 'width' || key === 'innerwidth') asked.width = value
    if (key === 'height' || key === 'innerheight') asked.height = value
  }
  return asked
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

/**
 * The pop-up's place: the size asked for within sane limits (and within the screen's work area),
 * centred on the app window. The position follows the app window, wherever it is.
 */
export function popupBounds(
  features: unknown,
  parent: Rectangle | undefined,
  workArea?: Pick<Rectangle, 'width' | 'height'>,
): Rectangle {
  const asked = popupFeatures(features)
  const maxWidth = Math.max(
    POPUP_MIN_SIZE.width,
    Math.min(POPUP_MAX_SIZE.width, workArea?.width ?? Infinity),
  )
  const maxHeight = Math.max(
    POPUP_MIN_SIZE.height,
    Math.min(POPUP_MAX_SIZE.height, workArea?.height ?? Infinity),
  )
  const width = clamp(asked.width ?? POPUP_DEFAULT_SIZE.width, POPUP_MIN_SIZE.width, maxWidth)
  const height = clamp(asked.height ?? POPUP_DEFAULT_SIZE.height, POPUP_MIN_SIZE.height, maxHeight)
  const around = parent ?? { x: 0, y: 0, width, height }
  return {
    x: Math.round(around.x + (around.width - width) / 2),
    y: Math.round(around.y + (around.height - height) / 2),
    width,
    height,
  }
}

/** The pop-up's title bar shows where it is: the page's origin, which the page can't change. */
export function popupTitle(url: unknown): string {
  try {
    const origin = new URL(String(url)).origin
    return origin === 'null' ? '' : origin
  } catch {
    return ''
  }
}

/**
 * The window a pop-up opens in. Electron keeps the opener's session for a window that keeps its
 * opener; these preferences lock it down like the Browser's tabs.
 */
export function popupWindowOptions(
  bounds: Rectangle,
  title: string,
): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    title,
    show: false,
    modal: false,
    useContentSize: true,
    autoHideMenuBar: true,
    minimizable: false,
    fullscreenable: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      plugins: false,
      spellcheck: false,
      allowRunningInsecureContent: false,
      webSecurity: true,
      navigateOnDragDrop: false,
      backgroundThrottling: true,
    },
  }
}
