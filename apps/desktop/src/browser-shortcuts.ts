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

/**
 * One of the app window's keys that it takes from its Browser pages too (apps/ui appKeys.ts, the
 * list Settings › Keyboard shortcuts shows, the rows marked `fromPages`: the tab keys and
 * Settings, as a browser keeps them from its pages), as the window tells the shell: `primary` is
 * Cmd on macOS and Ctrl elsewhere.
 */
export type WindowChord = {
  mod: 'primary' | 'control'
  key?: string
  code?: string
  shift?: boolean
  alt?: boolean
}

/** A window key pressed inside a Browser page, sent back to the window to act on. */
export type WindowKeyMessage = {
  key: string
  code: string
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
  repeat: boolean
}

const MAX_CHORDS = 200
const chordFields = new Set(['mod', 'key', 'code', 'shift', 'alt'])
const shortText = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= 32

/** The window's keys as it sent them, or undefined when the message is not such a list. */
export function parseWindowChords(value: unknown): WindowChord[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_CHORDS) return undefined
  const chords: WindowChord[] = []
  for (const one of value) {
    if (!isRecord(one) || Object.keys(one).some((field) => !chordFields.has(field)))
      return undefined
    const { mod, key, code, shift, alt } = one
    if (mod !== 'primary' && mod !== 'control') return undefined
    if (key === undefined && code === undefined) return undefined
    if (key !== undefined && !shortText(key)) return undefined
    if (code !== undefined && !shortText(code)) return undefined
    if (shift !== undefined && typeof shift !== 'boolean') return undefined
    if (alt !== undefined && typeof alt !== 'boolean') return undefined
    chords.push({
      mod,
      ...(key === undefined ? {} : { key: (key as string).toLowerCase() }),
      ...(code === undefined ? {} : { code: code as string }),
      shift: shift === true,
      alt: alt === true,
    })
  }
  return chords
}

/** Whether `input` is one of the window's keys. */
export function isWindowKey(
  input: BrowserShortcutInput,
  chords: readonly WindowChord[],
  platform: NodeJS.Platform,
): boolean {
  const mac = platform === 'darwin'
  const key = input.key.toLowerCase()
  return chords.some((chord) => {
    const held =
      chord.mod === 'control'
        ? input.control && !input.meta
        : mac
          ? input.meta && !input.control
          : input.control && !input.meta
    if (!held || input.shift !== (chord.shift === true) || input.alt !== (chord.alt === true))
      return false
    return chord.key === key || (chord.code !== undefined && chord.code === input.code)
  })
}

export function isWindowKeyMessage(value: unknown): value is WindowKeyMessage {
  if (!isRecord(value)) return false
  const { key, code, control, meta, alt, shift, repeat } = value
  return (
    Object.keys(value).length === 7 &&
    shortText(key) &&
    typeof code === 'string' &&
    code.length <= 32 &&
    [control, meta, alt, shift, repeat].every((flag) => typeof flag === 'boolean')
  )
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
  send(channel: 'harness:windowKey', message: WindowKeyMessage): void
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

/**
 * Route the keys pressed inside a guest page to the window that shows it: the Browser keys
 * first, then the window's own keys (`windowChords`, as the window last sent them), which the
 * window then handles as if pressed there. Every other key stays the page's.
 */
export function forwardBrowserShortcuts(
  guest: BrowserGuest,
  embedder: BrowserEmbedder,
  platform: NodeJS.Platform = process.platform,
  windowChords: () => readonly WindowChord[] = () => [],
): void {
  guest.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const action = browserShortcut(input, platform)
    if (action) {
      // Neither the page nor the window menu gets the key: Ctrl+W would close
      // the app window and Ctrl+L would move focus to the chat composer.
      event.preventDefault()
      if (input.isAutoRepeat || embedder.isDestroyed()) return
      embedder.send('harness:browserShortcut', { guestId: guest.id, action })
      return
    }
    if (!isWindowKey(input, windowChords(), platform)) return
    event.preventDefault()
    if (embedder.isDestroyed()) return
    embedder.send('harness:windowKey', {
      key: input.key,
      code: input.code ?? '',
      control: input.control,
      meta: input.meta,
      alt: input.alt,
      shift: input.shift,
      repeat: input.isAutoRepeat === true,
    })
  })
}
