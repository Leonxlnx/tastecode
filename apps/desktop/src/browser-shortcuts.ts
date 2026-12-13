/**
 * Browser keys for the in-app Browser tab while focus is inside its page.
 *
 * A focused <webview> guest receives every key press itself, so the
 * renderer's own handler for these keys (the classic client's browserShortcut,
 * which this mirrored) never sees them. The guest's before-input-event takes them first, keeps them from
 * the page and from the window menu, and tells the window which guest asked.
 */
export const BROWSER_SHORTCUT_ACTIONS = [
  'back',
  'forward',
  'reload',
  'hardReload',
  'address',
  'close',
  'find',
  'zoomIn',
  'zoomOut',
  'zoomReset',
] as const

export type BrowserShortcutAction = (typeof BROWSER_SHORTCUT_ACTIONS)[number]

export type BrowserShortcutMessage = { guestId: number; action: BrowserShortcutAction }

export type BrowserShortcutInput = {
  type?: string
  key: string
  code?: string
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
  isAutoRepeat?: boolean
}

/**
 * Back Alt+Left, forward Alt+Right, reload Ctrl+R or F5, reload past the cache
 * Ctrl+Shift+R or Ctrl+F5, address Ctrl+L, close tab Ctrl+W, find Ctrl+F and the page's zoom
 * Ctrl+= / Ctrl++ / Ctrl+- / Ctrl+0. macOS uses Cmd: Cmd+[ and Cmd+] for history, because
 * Option+Left and Cmd+Left move the caret in a text field there. While the page has focus its
 * zoom keys zoom the page, as in a browser; elsewhere they still zoom the app.
 */
export function browserShortcut(
  input: BrowserShortcutInput,
  platform: NodeJS.Platform,
): BrowserShortcutAction | undefined {
  const mac = platform === 'darwin'
  const key = input.key.toLowerCase()
  const primary = mac ? input.meta && !input.control : input.control && !input.meta
  // Ctrl++ is Ctrl+Shift+= on a US keyboard; the + key itself on many others.
  if (primary && !input.alt && key === '+') return 'zoomIn'
  // As in browsers: a reload that bypasses the cache, for a stylesheet a server cached.
  if (input.shift) return primary && !input.alt && key === 'r' ? 'hardReload' : undefined
  if (!mac && input.control && !input.meta && !input.alt && input.key === 'F5') return 'hardReload'
  if (primary && !input.alt) {
    if (key === 'r') return 'reload'
    if (key === 'l') return 'address'
    if (key === 'w') return 'close'
    if (key === 'f') return 'find'
    if (key === '=') return 'zoomIn'
    if (key === '-') return 'zoomOut'
    if (key === '0') return 'zoomReset'
    if (mac && (key === '[' || input.code === 'BracketLeft')) return 'back'
    if (mac && (key === ']' || input.code === 'BracketRight')) return 'forward'
    return undefined
  }
  if (mac || input.control || input.meta) return undefined
  if (input.alt && input.key === 'ArrowLeft') return 'back'
  if (input.alt && input.key === 'ArrowRight') return 'forward'
  if (!input.alt && input.key === 'F5') return 'reload'
  return undefined
}

const browserShortcutActions = new Set<string>(BROWSER_SHORTCUT_ACTIONS)

export function isBrowserShortcutMessage(value: unknown): value is BrowserShortcutMessage {
  if (!isRecord(value)) return false
  const { guestId, action } = value
  return (
    Object.keys(value).length === 2 &&
    typeof guestId === 'number' &&
    Number.isSafeInteger(guestId) &&
    guestId > 0 &&
    typeof action === 'string' &&
    browserShortcutActions.has(action)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

type BrowserGuest = {
  readonly id: number
  on(
    event: 'before-input-event',
    listener: (event: { preventDefault(): void }, input: BrowserShortcutInput) => void,
  ): unknown
}

type BrowserEmbedder = {
  isDestroyed(): boolean
  send(channel: 'harness:browserShortcut', message: BrowserShortcutMessage): void
}

/** The Browser keys a pop-up window acts on itself; it has no address field, find bar or zoom
    level of its own, so those keys stay its page's, as before. */
const POPUP_ACTIONS: ReadonlySet<BrowserShortcutAction> = new Set([
  'back',
  'forward',
  'reload',
  'hardReload',
  'close',
])

type PopupPage = {
  on(
    event: 'before-input-event',
    listener: (event: { preventDefault(): void }, input: BrowserShortcutInput) => void,
  ): unknown
  reload(): void
  reloadIgnoringCache(): void
  readonly navigationHistory: {
    canGoBack(): boolean
    canGoForward(): boolean
    goBack(): void
    goForward(): void
  }
}

/**
 * The Browser keys pressed in a pop-up window's page (it has no menu on Windows, and is no
 * <webview> a window could be told about): they act on that pop-up only. Close ends the pop-up
 * through `close` (never the app window), reload, back and forward work on its own page.
 * Nothing is sent to the app window.
 *
 * Windows and Linux only. On macOS the app menu stays the global menu, and its File > Close item
 * keeps its accelerator: a pop-up's Cmd+W already closes it there, and acting here as well could
 * act twice. macOS keeps the behaviour it had until that is checked on a Mac.
 */
export function handlePopupShortcuts(
  page: PopupPage,
  window: { isDestroyed(): boolean },
  close: () => void,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === 'darwin') return
  page.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const action = browserShortcut(input, platform)
    if (!action || !POPUP_ACTIONS.has(action)) return
    event.preventDefault()
    if (input.isAutoRepeat || window.isDestroyed()) return
    const history = page.navigationHistory
    if (action === 'close') close()
    else if (action === 'reload') page.reload()
    else if (action === 'hardReload') page.reloadIgnoringCache()
    else if (action === 'back' && history.canGoBack()) history.goBack()
    else if (action === 'forward' && history.canGoForward()) history.goForward()
  })
}

/** Route the Browser keys pressed inside a guest page to the window that shows it. */
export function forwardBrowserShortcuts(
  guest: BrowserGuest,
  embedder: BrowserEmbedder,
  platform: NodeJS.Platform = process.platform,
): void {
  guest.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const action = browserShortcut(input, platform)
    if (!action) return
    // Neither the page nor the window menu gets the key: Ctrl+W would close
    // the app window and Ctrl+L would move focus to the chat composer.
    event.preventDefault()
    if (input.isAutoRepeat || embedder.isDestroyed()) return
    embedder.send('harness:browserShortcut', { guestId: guest.id, action })
  })
}
