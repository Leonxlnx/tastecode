/**
 * The desktop shell's calls for the in-app Browser (apps/desktop `preload.ts`, `window.harness`):
 * keys pressed inside a page, downloads, extensions and site permissions. Read through a local
 * type, as panel/AgentBrowser.ts does; outside the desktop app every call is missing and the
 * Browser simply has none of it.
 */
import { useSyncExternalStore } from 'react'

export type BrowserKey =
  | 'back'
  | 'forward'
  | 'reload'
  | 'hardReload'
  | 'address'
  | 'close'
  | 'find'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'

export type BrowserDownload = {
  id: string
  name: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  received: number
  total: number
}

export type BrowserExtension = {
  folder: string
  name: string
  version: string
  description: string
  enabled: boolean
  error?: string
}

export type ExtensionsAnswer = { extensions: BrowserExtension[]; error?: string }

export type SitePermissionEntry = {
  site: string
  permissions: Partial<Record<'camera' | 'microphone' | 'notifications', 'allow' | 'block'>>
}

/** A Browser page stopped answering (a busy loop), or answers again; or it flooded its console
    so hard that the shell slowed it down or ended it (apps/desktop browser-console.ts). */
export type BrowserPageState = 'unresponsive' | 'responsive' | 'flooded'

/**
 * What the Browser's rules did with a page, which its view never hears (apps/desktop
 * browser-page-notice.ts). 'refused': the page wanted to go to an address the Browser doesn't open.
 * 'download': the address loaded is a file, which is being saved; the page stays as it was.
 * 'unsaved': the page has unsaved changes and was kept up; the address is where it was going by
 * itself ('' when that can't be known).
 */
export type BrowserPageNotice = 'refused' | 'download' | 'unsaved'

/** One of the window's own keys, pressed inside a Browser page (apps/desktop browser-shortcuts.ts). */
export type WindowKey = {
  key: string
  code: string
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
  repeat: boolean
}

type BrowserShell = {
  onBrowserShortcut?: (listener: (guestId: number, action: BrowserKey) => void) => () => void
  setWindowKeys?: (chords: unknown) => void
  onWindowKey?: (listener: (key: WindowKey) => void) => () => void
  onBrowserPageState?: (listener: (guestId: number, state: BrowserPageState) => void) => () => void
  onBrowserPageNotice?: (
    listener: (guestId: number, notice: BrowserPageNotice, url: string) => void,
  ) => () => void
  restartBrowserPage?: (guestId: number) => Promise<boolean>
  leaveBrowserPage?: (guestId: number) => Promise<boolean>
  onBrowserDownload?: (listener: (download: BrowserDownload) => void) => () => void
  browserDownloadAction?: (id: string, action: 'show' | 'cancel') => Promise<void>
  browserExtensions?: () => Promise<ExtensionsAnswer>
  addBrowserExtension?: () => Promise<ExtensionsAnswer>
  setBrowserExtensionEnabled?: (folder: string, enabled: boolean) => Promise<ExtensionsAnswer>
  removeBrowserExtension?: (folder: string) => Promise<ExtensionsAnswer>
  browserSitePermissions?: () => Promise<SitePermissionEntry[]>
  forgetBrowserSite?: (site: string | null) => Promise<SitePermissionEntry[]>
  clearBrowserData?: () => Promise<void>
}

export function browserShell(): BrowserShell {
  const bridge: unknown = (globalThis as { harness?: unknown }).harness
  return typeof bridge === 'object' && bridge !== null ? (bridge as BrowserShell) : {}
}

/**
 * A focused Browser page gets every key itself, so the window never saw its own keys there
 * (Ctrl+Tab, Ctrl+K, ...). This tells the shell which keys are the window's (`chords`, the list
 * Settings › Keyboard shortcuts shows); the shell takes them out of the page and sends them
 * back, and they are pressed again here, on the page's element, as if typed in the window.
 */
export function windowKeysFromPages(chords: unknown): () => void {
  const shell = browserShell()
  shell.setWindowKeys?.(chords)
  const stop = shell.onWindowKey?.((key) => {
    const at = document.activeElement ?? document.body
    at.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: key.key,
        code: key.code,
        ctrlKey: key.control,
        metaKey: key.meta,
        altKey: key.alt,
        shiftKey: key.shift,
        repeat: key.repeat,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  return () => stop?.()
}

/** The shell can manage the Browser's extensions and site permissions (the desktop app). */
export const browserProfileAvailable = () => typeof browserShell().browserExtensions === 'function'

/* ---------- Downloads: one list for the window, newest first ---------- */

const MAX_SHOWN = 20
let downloads: readonly BrowserDownload[] = []
const listeners = new Set<() => void>()
let hearing = false

function heard(download: BrowserDownload) {
  const rest = downloads.filter((one) => one.id !== download.id)
  const known = downloads.find((one) => one.id === download.id)
  // A new one goes first, and one that just ended; a step in between stays where it is.
  downloads =
    known?.state === download.state
      ? downloads.map((one) => (one.id === download.id ? download : one))
      : [download, ...rest].slice(0, MAX_SHOWN)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Heard from the first Browser on, for the window's life: a download goes on after its page
  // is closed, and the shell says only once that it ended.
  const hear = browserShell().onBrowserDownload
  if (!hearing && hear) {
    hearing = true
    hear(heard)
  }
  return () => void listeners.delete(listener)
}

/** This window's downloads from Browser pages. */
export function useBrowserDownloads(): readonly BrowserDownload[] {
  return useSyncExternalStore(subscribe, () => downloads)
}

/** The ones there is room for, in the list's order: those under way are never the ones left out. */
export function downloadsShown(list: readonly BrowserDownload[], most = 3): BrowserDownload[] {
  const under = list.filter((one) => one.state === 'progressing')
  const rest = list.filter((one) => one.state !== 'progressing')
  const shown = new Set([...under, ...rest].slice(0, most))
  return list.filter((one) => shown.has(one))
}

/** Takes a download off the list (the file stays where it is). */
export function dismissDownload(id: string) {
  downloads = downloads.filter((one) => one.id !== id)
  for (const listener of listeners) listener()
}

export function downloadAction(id: string, action: 'show' | 'cancel') {
  void browserShell()
    .browserDownloadAction?.(id, action)
    .catch(() => {})
}
