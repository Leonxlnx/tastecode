import path from 'node:path'
import type {
  BrowserWindow,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  WebContents,
} from 'electron'
import { LUNERI_CHANNELS as C } from './luneri-channels.js'

/**
 * Main's side of the luneri bridge (luneri-bridge.ts). Every handler first checks the sender:
 * the interface's own page, in its main frame, in one of the interface's own windows. Any
 * other sender (a webview guest, a subframe, a page that navigated elsewhere, the classic
 * renderer) is ignored. The host port in particular is full machine access.
 */

type PathApi = typeof path.posix

export type SenderFacts = {
  /** dev's own-renderer check on the sender's URL (own-renderer.ts / isOwnRenderer). */
  ownPage: boolean
  /** The sending frame is the top frame of its page. */
  mainFrame: boolean
  /** The sending frame's own URL passes the same own-renderer check. */
  ownFrameUrl: boolean
  /** webContents type: 'window' for an app window; 'webview' for a Browser panel guest. */
  type: string
  /** The sender belongs to the interface's main or side-chat window. */
  knownWindow: boolean
}

export function isAllowedLuneriSender(facts: SenderFacts): boolean {
  return (
    facts.ownPage &&
    facts.mainFrame &&
    facts.ownFrameUrl &&
    facts.type === 'window' &&
    facts.knownWindow
  )
}

/**
 * A path the page may move to the Trash: absolute, not a drive or filesystem root, nothing of
 * the app's own data, and neither the home folder nor a folder that holds it. Undefined when
 * it is not one.
 */
export function trashablePath(
  value: unknown,
  protectedDirectory: string,
  homeDirectory: string,
  pathApi: PathApi = path,
): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) return undefined
  if (!pathApi.isAbsolute(value)) return undefined
  const resolved = pathApi.resolve(value)
  if (pathApi.parse(resolved).root === resolved) return undefined
  // Compared without case: macOS and Windows disks ignore it, and refusing a folder that only
  // differs in case is the safe mistake.
  const within = (parent: string, child: string) => {
    const relative = pathApi.relative(parent.toLowerCase(), child.toLowerCase())
    return !relative.startsWith('..') && !pathApi.isAbsolute(relative)
  }
  // Neither the app's data nor a folder that holds it.
  if (within(protectedDirectory, resolved) || within(resolved, protectedDirectory)) return undefined
  // Not the home folder or a folder that holds it: a wrong path must not take everything.
  if (pathApi.isAbsolute(homeDirectory) && within(resolved, pathApi.resolve(homeDirectory)))
    return undefined
  return resolved
}

/** A path the page may show in the file manager: absolute, normalised. */
export function revealablePagePath(value: unknown, pathApi: PathApi = path): string | undefined {
  if (typeof value !== 'string' || value.includes('\0') || !pathApi.isAbsolute(value))
    return undefined
  return pathApi.normalize(value)
}

export type LuneriNote = { title: string; body: string; tag: string }

export function parseLuneriNote(value: unknown): LuneriNote | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { title, body, tag } = value as Record<string, unknown>
  if (typeof title !== 'string' || typeof body !== 'string' || typeof tag !== 'string')
    return undefined
  if (tag.length === 0 || tag.length > 256) return undefined
  return { title: title.slice(0, 120), body: body.slice(0, 240), tag }
}

export type LuneriTheme = 'system' | 'light' | 'dark'

export function parseLuneriTheme(value: unknown): LuneriTheme | undefined {
  return value === 'system' || value === 'light' || value === 'dark' ? value : undefined
}

export type LuneriIpcDependencies = {
  ipcMain: Pick<IpcMain, 'on' | 'handle'>
  isAllowedSender: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean
  windowOf: (contents: WebContents) => BrowserWindow | null
  connectHost: (contents: WebContents) => void
  pickFolder: (window: BrowserWindow | null) => Promise<string | null>
  trash: (path: string) => Promise<boolean>
  reveal: (path: string) => void
  protectedDirectory: string
  /** The user's home folder: neither it nor a folder holding it is ever trashed. */
  homeDirectory: string
  popOut: (from: BrowserWindow | null) => void
  isSideChatWindow: (window: BrowserWindow) => boolean
  notify: (note: LuneriNote, sender: WebContents) => void
  terminalMenu: (sender: WebContents, selected: boolean) => void
  /**
   * The page's light or dark choice (the designer's `app:theme`): sets what
   * `prefers-color-scheme` follows and answers whether the window is dark now. Undefined only
   * asks.
   */
  setTheme: (theme: LuneriTheme | undefined) => boolean
  /** The page applied a zoom; macOS moves the traffic lights onto the zoomed top row. */
  followZoom: (window: BrowserWindow, zoom: number) => void
}

export function registerLuneriIpc(deps: LuneriIpcDependencies): void {
  const { ipcMain } = deps
  const on = (channel: string, listener: (event: IpcMainEvent, value: unknown) => void) =>
    ipcMain.on(channel, (event, value: unknown) => {
      if (deps.isAllowedSender(event)) listener(event, value)
    })

  on(C.hostConnect, (event) => deps.connectHost(event.sender))
  ipcMain.handle(C.openFolder, async (event) => {
    if (!deps.isAllowedSender(event)) return null
    return deps.pickFolder(deps.windowOf(event.sender))
  })
  ipcMain.handle(C.trash, async (event, value: unknown) => {
    if (!deps.isAllowedSender(event)) return false
    const target = trashablePath(value, deps.protectedDirectory, deps.homeDirectory)
    return target ? deps.trash(target) : false
  })
  on(C.reveal, (_event, value) => {
    const target = revealablePagePath(value)
    if (target) deps.reveal(target)
  })
  on(C.popOut, (event) => deps.popOut(deps.windowOf(event.sender)))
  on(C.pin, (event, pinned) => {
    const window = deps.windowOf(event.sender)
    if (window && deps.isSideChatWindow(window)) window.setAlwaysOnTop(pinned === true, 'floating')
  })
  on(C.notify, (event, value) => {
    const note = parseLuneriNote(value)
    if (note) deps.notify(note, event.sender)
  })
  on(C.terminalMenu, (event, selected) => deps.terminalMenu(event.sender, selected === true))
  ipcMain.handle(C.theme, (event, value: unknown) => {
    if (!deps.isAllowedSender(event)) return false
    return deps.setTheme(parseLuneriTheme(value))
  })
  on(C.minimize, (event) => deps.windowOf(event.sender)?.minimize())
  on(C.toggleMaximize, (event) => {
    const window = deps.windowOf(event.sender)
    if (!window) return
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  on(C.close, (event) => deps.windowOf(event.sender)?.close())
  on(C.zoom, (event, zoom) => {
    const window = deps.windowOf(event.sender)
    // The page's own bounds (luneri-bridge.ts zoom.set).
    if (window && typeof zoom === 'number' && Number.isFinite(zoom) && zoom >= 0.25 && zoom <= 5)
      deps.followZoom(window, zoom)
  })
}

/**
 * Tells a window's page what its drawn window buttons need: whether it is maximised and
 * whether it is in full screen. After each load and on every change.
 */
export function reportLuneriFrame(window: BrowserWindow): void {
  const send = () => {
    if (window.isDestroyed()) return
    window.webContents.send(C.maximized, window.isMaximized())
    window.webContents.send(C.fullScreen, window.isFullScreen())
  }
  window.on('maximize', send)
  window.on('unmaximize', send)
  window.on('enter-full-screen', send)
  window.on('leave-full-screen', send)
  window.webContents.on('did-finish-load', send)
}
