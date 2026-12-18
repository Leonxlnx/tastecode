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

type BrowserShell = {
  onBrowserShortcut?: (listener: (guestId: number, action: BrowserKey) => void) => () => void
  onBrowserPageState?: (listener: (guestId: number, state: BrowserPageState) => void) => () => void
  restartBrowserPage?: (guestId: number) => Promise<boolean>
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

/** The shell can manage the Browser's extensions and site permissions (the desktop app). */
export const browserProfileAvailable = () => typeof browserShell().browserExtensions === 'function'

/* ---------- Downloads: one list for the window, newest first ---------- */

const MAX_SHOWN = 20
let downloads: readonly BrowserDownload[] = []
const listeners = new Set<() => void>()
let unsubscribe: (() => void) | undefined

function heard(download: BrowserDownload) {
  const rest = downloads.filter((one) => one.id !== download.id)
  const known = downloads.some((one) => one.id === download.id)
  // A new one goes first; an update stays where it is.
  downloads = known
    ? downloads.map((one) => (one.id === download.id ? download : one))
    : [download, ...rest].slice(0, MAX_SHOWN)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  unsubscribe ??= browserShell().onBrowserDownload?.(heard)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}

/** This window's downloads from Browser pages. */
export function useBrowserDownloads(): readonly BrowserDownload[] {
  return useSyncExternalStore(subscribe, () => downloads)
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
