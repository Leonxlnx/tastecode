import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'

/**
 * The rules for a page's pop-up ("Sign in with ..." in pop-up mode): window.open with a size,
 * which Chromium reports as the 'new-window' disposition. It opens as a small child window of the
 * app, in the opener's session with the opener relationship intact (window.opener, postMessage,
 * window.close), sandboxed, without Node and without a preload. Only after a real input on the
 * opener: one pop-up per input, within the time Chromium keeps a user activation. Everything
 * else a page opens right after an input loads in its own tab; without one it opens nothing.
 */

/**
 * How long after an input a page may open its pop-up. A "Sign in" button opens it from its own
 * click handler, within milliseconds; one second leaves room for a short await in that handler
 * on a busy machine. Chromium keeps an activation for five seconds, but that is the only rule
 * here (Electron has no pop-up blocker behind it), so the window is kept to a fifth of that:
 * far less time for a timer to ride on someone's click.
 */
export const POPUP_GESTURE_MS = 1_000
/**
 * How long after a click or key press a page may load a new-tab link or a plain window.open in
 * the tab itself: Chromium's own user activation, five seconds, so a handler that first waits for
 * a request (an export, a payment, a sign-in redirect) still opens what it asked for. Without any
 * press it opens nothing.
 */
export const LINK_GESTURE_MS = 5_000
/** A key counts as still held only this long: a key-up that never arrived (it went to a page
    that has gone) must not keep the next press of that key from counting. */
export const KEY_HELD_MS = 3_000
/** At most this many pop-up windows of one page are open at once ("Sign in" needs one; a second
    covers a site that opens a new one before the old one has closed). */
export const MAX_OPEN_POPUPS = 2
/** How long a pop-up opened empty may wait for its address or its content ("Sign in" libraries
    open the window first, then ask their server where it goes). */
export const POPUP_EMPTY_MS = 30_000
/** The choice a page's alert or confirm box offers from its second on. */
export const NO_MORE_DIALOGS = 'Show no more messages from this page until it is closed'
export const POPUP_DEFAULT_SIZE = { width: 500, height: 600 }
export const POPUP_MIN_SIZE = { width: 320, height: 240 }
export const POPUP_MAX_SIZE = { width: 1000, height: 900 }

/** Input events that give a page a user activation, as Chromium counts them: a mouse button or
    a key going down (not a repeat), a touch ending. */
const ACTIVATING_INPUT = new Set(['mouseDown', 'rawKeyDown', 'keyDown', 'touchEnd'])

export function isActivatingInput(type: unknown): boolean {
  return typeof type === 'string' && ACTIVATING_INPUT.has(type)
}

const KEY_INPUT = new Set(['rawKeyDown', 'keyDown', 'keyUp', 'char'])

/** A keyboard event of Electron's input-event. */
export function isKeyInput(type: unknown): boolean {
  return typeof type === 'string' && KEY_INPUT.has(type)
}

/** The parts of Electron's input-event the gate reads. */
export type PopupInput = { type?: unknown; modifiers?: readonly string[]; keyCode?: unknown }

/** A request for a pop-up window rather than a tab (a link's target=_blank is a tab). */
export function isPopupRequest(disposition: unknown): boolean {
  return disposition === 'new-window'
}

/**
 * One pop-up per user input on the opener's current document, within the gate's window; a
 * page's own timers or a script without an input open none. A key held down counts once (its
 * repeats and the second key-down event of the same press do not), and a gesture is forgotten
 * when the page goes to another document (`reset`), so it never serves the next page.
 */
export class PopupGate {
  #input: number | undefined
  /** The input the last `take` used, until the next input. */
  #taken: number | undefined
  #givenBack = false
  /** Keys down, with when they went down. */
  #keysDown = new Map<string, number>()
  /** `windowMs`: how long an input counts (POPUP_GESTURE_MS for a window, LINK_GESTURE_MS for
      loading in the page). `keyHeldMs`: how long a key without its key-up keeps blocking its next
      key-down (KEY_HELD_MS for loading in the page; a window's gate keeps it until a key-up, a
      click or a new document, so a repeat that lacks its flag never arms a window again). */
  readonly #windowMs: number
  readonly #keyHeldMs: number
  constructor(windowMs: number = POPUP_GESTURE_MS, keyHeldMs: number = Infinity) {
    this.#windowMs = windowMs
    this.#keyHeldMs = keyHeldMs
  }
  /** An input event on the page (Electron's input-event, or a key or mouse event before it). */
  noteInput(input: PopupInput, now: number): void {
    const key = typeof input.keyCode === 'string' ? input.keyCode : ''
    if (input.type === 'keyUp') {
      this.#keysDown.delete(key)
      return
    }
    if (!isActivatingInput(input.type)) return
    if (input.type === 'rawKeyDown' || input.type === 'keyDown') {
      if (input.modifiers?.includes('isautorepeat')) return
      // The second key-down event of the same press counts once; a key whose key-up never came
      // stops blocking after `keyHeldMs` (a held key's own repeats are flagged and never count).
      const down = this.#keysDown.get(key)
      if (down !== undefined && now >= down && now - down < this.#keyHeldMs) return
      this.#keysDown.set(key, now)
    } else if (input.type === 'mouseDown') {
      // A key-up that went elsewhere (focus left the page) would leave its key stuck.
      this.#keysDown.clear()
    }
    this.#input = now
    this.#taken = undefined
    this.#givenBack = false
  }
  /** The page's main frame went to another document: an earlier gesture serves nothing there. */
  reset(): void {
    this.#input = undefined
    this.#taken = undefined
    this.#givenBack = false
    // A key-up the last document took with it must not keep the next press from counting.
    this.#keysDown.clear()
  }
  /** An input the page may still act on: within the gate's window, and not used by a pop-up. */
  recent(now: number): boolean {
    const input = this.#input
    return input !== undefined && now - input <= this.#windowMs && now >= input
  }
  take(now: number): boolean {
    if (!this.recent(now)) return false
    this.#taken = this.#input
    this.#input = undefined
    return true
  }
  /** What took the input was not the page's to open: the input counts again, as old as it is. */
  giveBack(): void {
    if (this.#taken === undefined) return
    this.#input = this.#taken
    this.#taken = undefined
    this.#givenBack = true
  }
  /** The last input was taken and given back. */
  get givenBack(): boolean {
    return this.#givenBack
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
 * A request that must open no pop-up window: `noopener` / `noreferrer` in window.open's
 * features ask for a window without its opener, which Electron may make outside the opener's
 * session. Matched anywhere in the string (any spelling or value), so it fails closed.
 */
export function isDetachedPopupRequest(features: unknown): boolean {
  return typeof features === 'string' && /noopener|noreferrer/i.test(features)
}

/** A URL's web origin, or undefined (opaque, unparsable, missing). */
export function webOrigin(url: unknown): string | undefined {
  return parsedUrl(url)?.origin
}

/**
 * Whether window.open came from the document in the opener's main frame. Electron names no
 * frame for the request, but the referrer is the asking document's address (or origin) under
 * its referrer policy, and a frame cannot claim another origin's: a cross-site iframe has its
 * own. No referrer (a no-referrer policy) or no main-frame origin is a no. For an empty pop-up,
 * which gets no referrer from an https page, the origin of its own document stands in: it is
 * that of the document that opened it.
 */
export function isFromMainFrame(referrerUrl: unknown, mainFrameOrigin: unknown): boolean {
  const origin = webOrigin(referrerUrl)
  return origin !== undefined && typeof mainFrameOrigin === 'string' && origin === mainFrameOrigin
}

/**
 * The window a pop-up opens in, built only from these options (browser-popup-windows.ts): a
 * normal window with the OS frame and title bar, opaque, never on top, closable, movable, shown
 * in the taskbar, sized within limits. Every window key Electron 43 reads from a page's
 * window.open features (lib/browser/parse-features-string.ts) is set here, so none is left to
 * the page even where the options pass through Electron's merge; the preferences lock the page
 * down like the Browser's tabs (also the five web preferences a features string can carry).
 */
export function popupWindowOptions(
  bounds: Rectangle,
  title: string,
  minWidth: number = POPUP_MIN_SIZE.width,
): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    title,
    minWidth: Math.max(POPUP_MIN_SIZE.width, minWidth),
    minHeight: POPUP_MIN_SIZE.height,
    show: false,
    center: false,
    modal: false,
    frame: true,
    titleBarStyle: 'default',
    titleBarOverlay: false,
    transparent: false,
    opacity: 1,
    alwaysOnTop: false,
    closable: true,
    movable: true,
    resizable: true,
    minimizable: false,
    maximizable: true,
    focusable: true,
    skipTaskbar: false,
    kiosk: false,
    fullscreen: false,
    fullscreenable: false,
    simpleFullscreen: false,
    hasShadow: true,
    thickFrame: true,
    roundedCorners: true,
    enableLargerThanScreen: false,
    useContentSize: true,
    autoHideMenuBar: true,
    acceptFirstMouse: false,
    disableAutoHideCursor: false,
    hiddenInMissionControl: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      javascript: true,
      zoomFactor: 1,
      plugins: false,
      spellcheck: false,
      allowRunningInsecureContent: false,
      webSecurity: true,
      navigateOnDragDrop: false,
      backgroundThrottling: true,
      transparent: false,
      safeDialogs: true,
      safeDialogsMessage: NO_MORE_DIALOGS,
    },
  }
}

/** The parts of a BrowserWindow the after-creation check reads. */
export type PopupWindowShape = {
  getBounds(): Rectangle
  getContentBounds(): Rectangle
  getContentSize(): number[]
  getOpacity(): number
  isAlwaysOnTop(): boolean
  isClosable(): boolean
  isMovable(): boolean
  isFocusable(): boolean
  isKiosk(): boolean
  isFullScreen(): boolean
  isModal(): boolean
  getBackgroundColor(): string
}

/**
 * What is wrong with a pop-up's window as it was made, or undefined when it looks exactly as
 * required: a title bar (the window is taller than its content), opaque, not on top, closable,
 * movable, focusable, not full screen or kiosk, not modal, its content within the size limits.
 * A window with any problem is closed at once. The title bar is measured only where the
 * measurement means something: not on Linux (the window manager draws the frame outside what
 * Electron reports) and not for a window on no display (`onScreen` false: Windows reports no
 * frame there, as for the off-screen test mode; nobody sees such a window, and the page cannot
 * move it).
 */
export function popupWindowProblem(
  window: PopupWindowShape,
  platform: NodeJS.Platform = process.platform,
  onScreen = true,
): string | undefined {
  if (
    platform !== 'linux' &&
    onScreen &&
    window.getBounds().height <= window.getContentBounds().height
  )
    return 'no title bar'
  if (window.getOpacity() !== 1) return 'not opaque'
  if (!/^#(?:[0-9a-f]{6}|ff[0-9a-f]{6})$/i.test(window.getBackgroundColor()))
    return 'transparent background'
  if (window.isAlwaysOnTop()) return 'always on top'
  if (!window.isClosable()) return 'not closable'
  if (!window.isMovable()) return 'not movable'
  if (!window.isFocusable()) return 'not focusable'
  if (window.isKiosk() || window.isFullScreen()) return 'full screen'
  if (window.isModal()) return 'modal'
  const [width = 0, height = 0] = window.getContentSize()
  if (
    width < POPUP_MIN_SIZE.width ||
    width > POPUP_MAX_SIZE.width ||
    height < POPUP_MIN_SIZE.height ||
    height > POPUP_MAX_SIZE.height
  )
    return 'outside the size limits'
  return undefined
}
