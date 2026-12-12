import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'

/**
 * The rules for a page's pop-up ("Sign in with ..." in pop-up mode): window.open with a size,
 * which Chromium reports as the 'new-window' disposition. It opens as a small child window of the
 * app, in the opener's session with the opener relationship intact (window.opener, postMessage,
 * window.close), sandboxed, without Node and without a preload. Only after a real input on the
 * opener: one pop-up per input, within the time Chromium keeps a user activation. Everything
 * else a page opens loads in its own tab, as before.
 */

/**
 * How long after an input a page may open its pop-up. A "Sign in" button opens it from its own
 * click handler, within milliseconds; one second leaves room for a short await in that handler
 * on a busy machine. Chromium keeps an activation for five seconds, but that is the only rule
 * here (Electron has no pop-up blocker behind it), so the window is kept to a fifth of that:
 * far less time for a timer to ride on someone's click.
 */
export const POPUP_GESTURE_MS = 1_000
/** At most this many pop-up windows of one page are open at once ("Sign in" needs one; a second
    covers a site that opens a new one before the old one has closed). */
export const MAX_OPEN_POPUPS = 2
export const POPUP_DEFAULT_SIZE = { width: 500, height: 600 }
export const POPUP_MIN_SIZE = { width: 320, height: 240 }
export const POPUP_MAX_SIZE = { width: 1000, height: 900 }

/** Input events that give a page a user activation, as Chromium counts them: a mouse button or
    a key going down (not a repeat), a touch ending. */
const ACTIVATING_INPUT = new Set(['mouseDown', 'rawKeyDown', 'keyDown', 'touchEnd'])

export function isActivatingInput(type: unknown): boolean {
  return typeof type === 'string' && ACTIVATING_INPUT.has(type)
}

/** The parts of Electron's input-event the gate reads. */
export type PopupInput = { type?: unknown; modifiers?: readonly string[]; keyCode?: unknown }

/** A request for a pop-up window rather than a tab (a link's target=_blank is a tab). */
export function isPopupRequest(disposition: unknown): boolean {
  return disposition === 'new-window'
}

/**
 * One pop-up per user input on the opener's current document, within POPUP_GESTURE_MS of it; a
 * page's own timers or a script without an input open none. A key held down counts once (its
 * repeats and the second key-down event of the same press do not), and a gesture is forgotten
 * when the page goes to another document (`reset`), so it never serves the next page.
 */
export class PopupGate {
  #input: number | undefined
  #keysDown = new Set<string>()
  /** An input event on the page (Electron's input-event). */
  noteInput(input: PopupInput, now: number): void {
    const key = typeof input.keyCode === 'string' ? input.keyCode : ''
    if (input.type === 'keyUp') {
      this.#keysDown.delete(key)
      return
    }
    if (!isActivatingInput(input.type)) return
    if (input.type === 'rawKeyDown' || input.type === 'keyDown') {
      if (input.modifiers?.includes('isautorepeat') || this.#keysDown.has(key)) return
      this.#keysDown.add(key)
    } else if (input.type === 'mouseDown') {
      // A key-up that went elsewhere (focus left the page) would leave its key stuck.
      this.#keysDown.clear()
    }
    this.#input = now
  }
  /** The page's main frame went to another document: an earlier gesture serves nothing there. */
  reset(): void {
    this.#input = undefined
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
  minWidth: number = POPUP_MIN_SIZE.width,
): Rectangle {
  const asked = popupFeatures(features)
  const least = Math.max(POPUP_MIN_SIZE.width, minWidth)
  const maxWidth = Math.max(least, Math.min(POPUP_MAX_SIZE.width, workArea?.width ?? Infinity))
  const maxHeight = Math.max(
    POPUP_MIN_SIZE.height,
    Math.min(POPUP_MAX_SIZE.height, workArea?.height ?? Infinity),
  )
  const width = clamp(asked.width ?? POPUP_DEFAULT_SIZE.width, least, maxWidth)
  const height = clamp(asked.height ?? POPUP_DEFAULT_SIZE.height, POPUP_MIN_SIZE.height, maxHeight)
  const around = parent ?? { x: 0, y: 0, width, height }
  return {
    x: Math.round(around.x + (around.width - width) / 2),
    y: Math.round(around.y + (around.height - height) / 2),
    width,
    height,
  }
}

/**
 * The title bar is the only place a pop-up's site shows, and a title bar cuts off the END of a
 * title that is too long ("https://accounts.google.com.<padding>.evil.example" would show as
 * "https://accounts.google.com.…"). So the title is measured against the window: the origin when
 * it fits, else the host, else the end of the host after "…", and the window is never narrower
 * than the site's own name needs. Widths are estimates on the safe side: a lowercase host letter
 * in the system's title font is at most TITLE_CHAR_PX wide, and the icon and window buttons take
 * TITLE_FRAME_PX (Windows), or the space kept free around a centred title (macOS).
 */
export const TITLE_CHAR_PX = 11
export const TITLE_FRAME_PX = 200

const parsedUrl = (url: unknown) => {
  try {
    const parsed = new URL(String(url))
    return parsed.origin === 'null' ? undefined : parsed
  } catch {
    return undefined
  }
}

/**
 * The end of a host that names its site: the last two labels, or three when the second-last is
 * a short second-level suffix ("example.co.uk"), with the port. Without the public suffix list
 * this is a guess on the long side for most names; an IP address or a one-label host is whole.
 */
export function siteTail(url: unknown): string {
  const parsed = parsedUrl(url)
  if (!parsed) return ''
  const port = parsed.port ? `:${parsed.port}` : ''
  const host = parsed.hostname.replace(/\.$/, '')
  if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return host + port
  const labels = host.split('.')
  const keep = labels.length >= 3 && labels.at(-2)!.length <= 3 ? 3 : 2
  return labels.slice(-keep).join('.') + port
}

/** How many title characters fit in a window this wide. */
const titleChars = (width: number) => Math.floor((width - TITLE_FRAME_PX) / TITLE_CHAR_PX)

/** The narrowest window whose title still shows the site's own name (with the "…"). */
export function popupMinWidth(url: unknown): number {
  return TITLE_FRAME_PX + TITLE_CHAR_PX * (siteTail(url).length + 1)
}

/** The pop-up's title for a window this wide: where the page is, never what the page sets. */
export function popupTitle(url: unknown, width = Infinity): string {
  const parsed = parsedUrl(url)
  if (!parsed) return ''
  const fit = titleChars(width)
  if (parsed.origin.length <= fit) return parsed.origin
  if (parsed.host.length <= fit) return parsed.host
  return `…${parsed.host.slice(-Math.max(fit - 1, siteTail(url).length))}`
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
