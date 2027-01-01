import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type {
  BrowserWindow,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  WebContents,
} from 'electron'
import { parseDroppedPaths, type DroppedThing } from './dropped-folder-paths.js'
import { LUNERI_CHANNELS as C } from './luneri-channels.js'
import { parseLuneriGrounds, type LuneriGrounds } from './luneri-window.js'
import type { NotificationState } from './notification-state.js'
import type { WindowGlass } from './window-glass.js'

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

// Compared without case: macOS and Windows disks ignore it, and refusing a folder that only
// differs in case is the safe mistake.
function isWithin(parent: string, child: string, pathApi: PathApi): boolean {
  const relative = pathApi.relative(parent.toLowerCase(), child.toLowerCase())
  return (
    relative === '' ||
    (!relative.startsWith(`..${pathApi.sep}`) && relative !== '..' && !pathApi.isAbsolute(relative))
  )
}

/**
 * The checkout folder name when `resolved` lies strictly inside a chat checkout under
 * `worktreeRoot` (not `worktreeRoot` itself, not the checkout's root, and not Git metadata).
 */
function checkoutName(
  resolved: string,
  worktreeRoot: string,
  pathApi: PathApi,
): string | undefined {
  const relative = pathApi.relative(worktreeRoot.toLowerCase(), resolved.toLowerCase())
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(relative)
  ) {
    return undefined
  }
  const parts = relative.split(pathApi.sep)
  if (parts.length < 2 || parts.includes('.git')) return undefined
  const resolvedParts = resolved.split(pathApi.sep)
  return resolvedParts[resolvedParts.length - parts.length] || undefined
}

/**
 * A path the page may move to the Trash: absolute, not a drive or filesystem root, nothing of
 * the app's own data (except files and folders strictly inside a chat checkout under
 * `<data>/trees`, excluding Git metadata), and neither the home folder nor a folder that holds
 * it. Undefined when it is not one.
 */
export function trashablePath(
  value: unknown,
  protectedDirectory: string,
  homeDirectory: string,
  pathApi: PathApi = path,
  worktreeDirectory?: string,
): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) return undefined
  if (!pathApi.isAbsolute(value)) return undefined
  const resolved = pathApi.resolve(value)
  if (pathApi.parse(resolved).root === resolved) return undefined
  const protectedResolved = pathApi.resolve(protectedDirectory)
  const worktreeResolved = pathApi.resolve(
    worktreeDirectory ?? pathApi.join(protectedResolved, 'trees'),
  )
  // Never the app's data folder itself or a folder that holds it.
  if (isWithin(resolved, protectedResolved, pathApi)) return undefined
  // Inside the app's data, only descendants of a chat checkout under trees are trashable.
  if (
    isWithin(protectedResolved, resolved, pathApi) &&
    !checkoutName(resolved, worktreeResolved, pathApi)
  ) {
    return undefined
  }
  // Not the home folder or a folder that holds it: a wrong path must not take everything.
  if (
    pathApi.isAbsolute(homeDirectory) &&
    isWithin(resolved, pathApi.resolve(homeDirectory), pathApi)
  )
    return undefined
  return resolved
}

async function verifiedTrashTarget(
  value: unknown,
  protectedDirectory: string,
  homeDirectory: string,
  worktreeDirectory?: string,
): Promise<string | undefined> {
  const target = trashablePath(value, protectedDirectory, homeDirectory, path, worktreeDirectory)
  if (!target) return undefined
  const protectedResolved = path.resolve(protectedDirectory)
  const worktreeResolved = path.resolve(worktreeDirectory ?? path.join(protectedResolved, 'trees'))
  const inProtected = isWithin(protectedResolved, target, path)
  const expectedCheckout = inProtected
    ? checkoutName(target, worktreeResolved, path)?.toLowerCase()
    : undefined
  let realParent: string
  try {
    realParent = await realpath(path.dirname(target))
  } catch (error) {
    // Inside the app's data folder, require an existing checkout parent to verify symlinks and
    // git worktree metadata. Outside it, preserve letting the trash call reject missing paths.
    if (!inProtected && (error as NodeJS.ErrnoException)?.code === 'ENOENT') return target
    return undefined
  }
  const realProtected = await realpath(protectedResolved).catch(() =>
    inProtected ? undefined : protectedResolved,
  )
  if (!realProtected) return undefined
  const realHome = path.isAbsolute(homeDirectory)
    ? await realpath(homeDirectory).catch(() => path.resolve(homeDirectory))
    : homeDirectory
  const realWorktree = await realpath(worktreeResolved).catch(() =>
    inProtected ? undefined : path.join(realProtected, 'trees'),
  )
  if (!realWorktree) return undefined
  const realTarget = trashablePath(
    path.join(realParent, path.basename(target)),
    realProtected,
    realHome,
    path,
    realWorktree,
  )
  if (!realTarget) return undefined
  const realInProtected = isWithin(realProtected, realTarget, path)
  if (inProtected || realInProtected) {
    const realCheckout = checkoutName(realTarget, realWorktree, path)
    if (!realCheckout) return undefined
    // A symlink inside one checkout must never resolve outside that checkout.
    if (expectedCheckout !== undefined && realCheckout.toLowerCase() !== expectedCheckout)
      return undefined
    // Only a real git worktree root under trees is exempted from app-data protection.
    const checkoutRoot = path.join(realWorktree, realCheckout)
    try {
      const rootStat = await lstat(checkoutRoot)
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return undefined
      const gitMeta = await lstat(path.join(checkoutRoot, '.git'))
      if (gitMeta.isSymbolicLink() || (!gitMeta.isFile() && !gitMeta.isDirectory()))
        return undefined
    } catch {
      return undefined
    }
  }
  return target
}

/** A path the page may show in the file manager: absolute, normalised. */
export function revealablePagePath(value: unknown, pathApi: PathApi = path): string | undefined {
  if (typeof value !== 'string' || value.includes('\0') || !pathApi.isAbsolute(value))
    return undefined
  return pathApi.normalize(value)
}

export type LuneriNote = {
  title: string
  body: string
  tag: string
  silent?: boolean
  urgent?: boolean
}
/** What came of one. `waits`: an agent uses the computer, it comes up after that. */
export type SentNote = { sent: boolean; state: NotificationState; waits?: true }

export function parseLuneriNote(value: unknown): LuneriNote | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { title, body, tag, silent, urgent } = value as Record<string, unknown>
  if (typeof title !== 'string' || typeof body !== 'string' || typeof tag !== 'string')
    return undefined
  if (tag.length > 256) return undefined
  return {
    title: title.slice(0, 120),
    body: body.slice(0, 240),
    tag,
    ...(silent === true ? { silent } : {}),
    ...(urgent === true ? { urgent } : {}),
  }
}

/** The most chats one word may be about. */
const MOST_TAGS = 5_000

/** The chats that were seen; anything malformed is ignored whole. */
export function parseSeenTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MOST_TAGS) return undefined
  return value.every((tag): tag is string => typeof tag === 'string' && tag.length <= 256)
    ? value
    : undefined
}

/**
 * Whether the page plays the sound of a notification. Windows and macOS play the system's own
 * with every one that isn't silent; Electron hands a Linux desktop none, so there it is the page's.
 */
export const pagePlaysSound = (note: LuneriNote, platform: NodeJS.Platform): boolean =>
  platform === 'linux' && note.silent !== true

export type LuneriTheme = 'system' | 'light' | 'dark'

export function parseLuneriTheme(value: unknown): LuneriTheme | undefined {
  return value === 'system' || value === 'light' || value === 'dark' ? value : undefined
}

export type LuneriIpcDependencies = {
  ipcMain: Pick<IpcMain, 'on' | 'handle'>
  isAllowedSender: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean
  windowOf: (contents: WebContents) => BrowserWindow | null
  connectHost: (contents: WebContents) => void
  /** The system's dialog for a folder, or (`several`) for any number of them; none: cancelled. */
  pickFolders: (window: BrowserWindow | null, several: boolean) => Promise<string[]>
  /** What each dropped path is. */
  dropped: (paths: string[]) => Promise<DroppedThing[]>
  trash: (path: string) => Promise<boolean>
  reveal: (path: string) => void
  protectedDirectory: string
  /** Where chat worktrees live when different from `<protectedDirectory>/trees`. */
  worktreeDirectory?: string
  /** The user's home folder: neither it nor a folder holding it is ever trashed. */
  homeDirectory: string
  popOut: (from: BrowserWindow | null) => void
  isSideChatWindow: (window: BrowserWindow) => boolean
  notify: (note: LuneriNote, sender: WebContents) => void
  notificationsSeen: (tags: string[]) => void
  notificationState: (fresh: boolean) => Promise<NotificationState>
  testNotification: (note: LuneriNote, sender: WebContents) => Promise<SentNote>
  openNotificationSettings: () => void
  terminalMenu: (sender: WebContents, selected: boolean) => void
  /**
   * The page's light or dark choice (the designer's `app:theme`): sets what
   * `prefers-color-scheme` follows and answers whether the window is dark now. Undefined only
   * asks.
   */
  setTheme: (theme: LuneriTheme | undefined) => boolean
  /** A picture only the system can open, as a data URL (background-picture.ts). */
  picture: (path: unknown) => Promise<string | undefined>
  /** The ground each look's theme gives the windows, kept for the next start. */
  setGrounds: (grounds: LuneriGrounds) => void
  /** The main window as glass (window-glass.ts); undefined only asks. */
  glass: (on: boolean | undefined) => WindowGlass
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
    return (await deps.pickFolders(deps.windowOf(event.sender), false))[0] ?? null
  })
  ipcMain.handle(C.openFolders, async (event) => {
    if (!deps.isAllowedSender(event)) return []
    return deps.pickFolders(deps.windowOf(event.sender), true)
  })
  // The channel cannot tell a real drop from a made-up list, so it answers no more than what is
  // a folder and what is not, for a bounded number of paths.
  ipcMain.handle(C.dropped, async (event, value: unknown) => {
    if (!deps.isAllowedSender(event)) return []
    return deps.dropped(parseDroppedPaths(value))
  })
  ipcMain.handle(C.trash, async (event, value: unknown) => {
    if (!deps.isAllowedSender(event)) return false
    const target = await verifiedTrashTarget(
      value,
      deps.protectedDirectory,
      deps.homeDirectory,
      deps.worktreeDirectory,
    )
    return target ? deps.trash(target) : false
  })
  ipcMain.handle(C.picture, async (event, value: unknown) => {
    if (!deps.isAllowedSender(event)) return null
    return (await deps.picture(value)) ?? null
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
  on(C.notificationsSeen, (_event, value) => {
    const tags = parseSeenTags(value)
    if (tags) deps.notificationsSeen(tags)
  })
  ipcMain.handle(C.notificationState, async (event, fresh: unknown) =>
    deps.isAllowedSender(event) ? deps.notificationState(fresh === true) : 'unknown',
  )
  ipcMain.handle(C.notificationTest, async (event, value: unknown) => {
    const note = parseLuneriNote(value)
    if (!note || !deps.isAllowedSender(event)) return { sent: false, state: 'unknown' }
    return deps.testNotification(note, event.sender)
  })
  on(C.notificationSettings, () => deps.openNotificationSettings())
  on(C.terminalMenu, (event, selected) => deps.terminalMenu(event.sender, selected === true))
  ipcMain.handle(C.theme, (event, value: unknown) => {
    if (!deps.isAllowedSender(event)) return false
    return deps.setTheme(parseLuneriTheme(value))
  })
  on(C.grounds, (_event, value) => {
    const grounds = parseLuneriGrounds(value)
    if (grounds) deps.setGrounds(grounds)
  })
  ipcMain.handle(C.glass, (event, value: unknown) => {
    if (!deps.isAllowedSender(event)) return { on: false, can: 'no' }
    return deps.glass(typeof value === 'boolean' ? value : undefined)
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
  const send = (full?: boolean) => {
    if (window.isDestroyed()) return
    window.webContents.send(C.maximized, window.isMaximized())
    window.webContents.send(C.fullScreen, full ?? window.isFullScreen())
  }
  window.on('maximize', () => send())
  window.on('unmaximize', () => send())
  // While Windows tells of these two, `isFullScreen()` still answers with how it was before.
  window.on('enter-full-screen', () => send(true))
  window.on('leave-full-screen', () => send(false))
  window.webContents.on('did-finish-load', () => send())
}
