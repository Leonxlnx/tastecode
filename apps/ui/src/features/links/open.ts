/**
 * Where a link in a reply goes when it's clicked (the user's rules):
 * - a web address opens in the app's own browser (the right panel's Browser, the first one
 *   that isn't the agent's, made if there's none); Ctrl+click (⌘+click on a Mac) opens it in the system's browser.
 *   An address the app's browser doesn't load (http to another machine, mailto) always goes
 *   to the system's.
 * - a file or folder in the chat's folder, wherever it's named (a reply, a tool row, the card
 *   of changed files, Files, Changes), goes one of four ways (`OpenTarget`): a click opens it
 *   in the panel's Files, at its line; Ctrl+click (⌘) opens it with the system's default app;
 *   Shift+click shows it in Explorer or Finder; Ctrl+Shift+click (⇧⌘) opens it in the app's
 *   Browser (a page, a picture, an SVG or a PDF; anything else goes to Files; where the app's
 *   Browser can't load files, the system's default app shows it). The right
 *   button lists all four with their keys (`FileMenu.tsx`).
 *
 * The panel is asked the way the agent's browser asks it (panel/AgentBrowser.ts): whoever
 * holds the panel brings the tool up, and the pane that's up takes the ask, once.
 */
import { useEffect, useRef, useSyncExternalStore, type MouseEvent } from 'react'
import { host } from '../../host'
import { isInside, joinPath, relativeTo } from '../../paths'
import { webLinkKind } from './refs'

const MAC = /Mac|iP/.test(navigator.platform)

/** A file to open in the panel's Files: its folder, its path there, where in it. `dir`: a
    folder, shown open and selected in Files' tree. */
export type FileAsk = { root: string; path: string; line?: number; col?: number; dir?: boolean }

export type PanelAsk =
  | { tool: 'browser'; url: string }
  | ({ tool: 'files' } & FileAsk)
  /** The groups of parallel runs, just after one started. */
  | { tool: 'runs' }
  /** What a chat goes on with after its turn: its helpers, its background tasks. */
  | { tool: 'helpers' }
  | { tool: 'tasks' }

type Tool = PanelAsk['tool']

let asked: (PanelAsk & { id: number }) | null = null
let made = 0
const listeners = new Set<() => void>()
/** Who brings a tool up when it's asked for (the right panel of this window). */
const openers = new Set<(tool: Tool) => void>()

function tell() {
  for (const listener of listeners) listener()
}

/** Asks the panel to show a page or a file: false when this window has no panel. */
export function askPanel(ask: PanelAsk): boolean {
  if (!openers.size) return false
  asked = { ...ask, id: ++made }
  tell()
  for (const open of openers) open(ask.tool)
  return true
}

/** The ask for a tool, until a pane of it takes it. */
export function usePanelAsk<T extends Tool>(tool: T) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () =>
      asked?.tool === tool ? (asked as Extract<PanelAsk, { tool: T }> & { id: number }) : null,
  )
}

/** A pane takes the ask: false if another already has. */
export function takeAsk(id: number): boolean {
  if (asked?.id !== id) return false
  asked = null
  tell()
  return true
}

/** The right panel's part: it brings the tool up when one is asked for. */
export function usePanelAsks(open: (tool: Tool) => void) {
  // The opener's identity changes every render: the latest one is called.
  const latest = useRef(open)
  useEffect(() => {
    latest.current = open
  })
  useEffect(() => {
    const bringUp = (tool: Tool) => latest.current(tool)
    openers.add(bringUp)
    return () => void openers.delete(bringUp)
  }, [])
}

/* ---------- Clicks ---------- */

/** Ctrl+click, or ⌘+click on a Mac (where Ctrl+click is the right button). */
export const wantsSystem = (e: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>) =>
  MAC ? e.metaKey : e.ctrlKey

type Shell = {
  openExternal?: (url: string) => Promise<void>
  revealProjectFile?: (path: string, projectPath: string) => Promise<void>
  openProjectFile?: (path: string, projectPath: string) => Promise<string>
  /** The address the app's Browser shows a file of the chat's folder at (desktop-checked);
      null for one it won't show. Missing where the Browser shows no local files. */
  pageForProjectFile?: (path: string, projectPath: string) => Promise<string | null>
}

/** The desktop shell's bridge (apps/desktop `preload.ts`), where it's there. */
function shell(): Shell | undefined {
  const bridge: unknown = (globalThis as { harness?: unknown }).harness
  return typeof bridge === 'object' && bridge !== null ? (bridge as Shell) : undefined
}

/** Opens an address in the system's browser (or mail app): http, https and mailto only. */
export function openOutside(url: string) {
  if (!webLinkKind(url)) return
  const calls = shell()
  if (calls?.openExternal) void calls.openExternal(url).catch(() => {})
  else if (host.available && url.startsWith('https:')) host.send({ type: 'link.open', url })
  else window.open(url, '_blank', 'noopener,noreferrer')
}

/** A web address in a reply, clicked. */
export function openWebLink(url: string, e: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>) {
  const kind = webLinkKind(url)
  if (!kind) return
  if (kind === 'page' && !wantsSystem(e) && host.available && askPanel({ tool: 'browser', url }))
    return
  openOutside(url)
}

/* ---------- Files and folders ---------- */

/** The four ways a named file goes: Files, the app's Browser, Explorer/Finder, the default app. */
export type OpenTarget = 'files' | 'browser' | 'reveal' | 'system'

/**
 * A file or folder in a chat's folder (`root`), `path` inside it with forward slashes.
 * `masked`: the words shown for it name another file (a Markdown link `[a.pdf](b.chm)`); such a
 * link never opens with the default app or in the Browser, it shows the real file in its folder.
 */
export type OpenFile = FileAsk & { masked?: boolean }

type Keys = Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>

/** What the app's Browser shows of a file on this computer: a page, a picture, an SVG, a PDF. */
const BROWSABLE = /\.(?:html?|svg|pdf|png|jpe?g|gif|webp|avif|bmp|ico)$/i
export const browsable = (path: string) => BROWSABLE.test(path)

/** Whether the app's Browser shows files of the chat's folder here (the desktop shell says so). */
export const browserShowsFiles = () => typeof shell()?.pageForProjectFile === 'function'

/** Whether the app's Browser is a way for this file: a page, picture, SVG or PDF, where it can. */
export const opensInBrowser = (file: Pick<OpenFile, 'path' | 'dir'>) =>
  !file.dir && browsable(file.path) && browserShowsFiles()

/**
 * What the desktop opens with the default app (apps/desktop/src/open-project-file.ts keeps the
 * list and decides): here only so the menu offers what will happen. Anything else, Ctrl+click
 * included, is shown in its folder.
 */
const WITH_APP =
  /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|heic|heif|ico|svg|pdf|html?|mp3|wav|m4a|aac|flac|ogg|opus|mp4|m4v|mov|webm|mkv|avi)$/i
/**
 * Word, Excel and PowerPoint documents: on Windows the desktop opens them when Microsoft Office is
 * their program, after marking them as downloaded (else it shows them in their folder).
 */
const WITH_APP_MARKED = /\.(?:docx|xlsx|pptx)$/i
export const opensWithApp = (file: Pick<OpenFile, 'path' | 'dir' | 'masked'>) =>
  !file.dir &&
  !file.masked &&
  (WITH_APP.test(file.path) ||
    (window.yolren?.platform === 'win32' && WITH_APP_MARKED.test(file.path)))

/** Whether a file is one for the person's code editor (features/editors): not a folder, and no
    picture, sound or document, which it doesn't show; an SVG and a page are code too. */
export const inEditor = (file: Pick<OpenFile, 'path' | 'dir' | 'masked'>) =>
  !file.dir &&
  !file.masked &&
  !WITH_APP_MARKED.test(file.path) &&
  (!WITH_APP.test(file.path) || /\.(?:svg|html?)$/i.test(file.path))

/** Which way a click goes, by its keys. */
export function targetOf(e: Keys): OpenTarget {
  const system = wantsSystem(e)
  if (system && e.shiftKey) return 'browser'
  if (system) return 'system'
  if (e.shiftKey) return 'reveal'
  return 'files'
}

/** The keys of each way, as the menu shows them (keys apart, as Settings > Keyboard shortcuts writes them). */
export const TARGET_KEYS: Record<OpenTarget, string> = MAC
  ? { files: 'Click', system: '⌘ click', reveal: '⇧ click', browser: '⇧⌘ click' }
  : { files: 'Click', system: 'Ctrl click', reveal: 'Shift click', browser: 'Ctrl Shift click' }

/**
 * A path as a tool or a turn names it (inside the chat's folder it's relative, elsewhere
 * absolute) as a file of that folder: null for one outside it, which none of the four ways
 * open (they're kept to the chat's folder).
 */
export function inFolder(root: string | null, path: string | undefined): OpenFile | null {
  if (!root || !path) return null
  // A path that climbs (..) or stays (.) is never taken for a file of the folder.
  if (path.split(/[\\/]/).some((part) => part === '..' || part === '.')) return null
  const absolute = /^(?:[a-z]:)?[\\/]/i.test(path)
  if (!absolute) return { root, path: path.replaceAll('\\', '/') }
  if (!isInside(path, root) || path.length <= root.length) return null
  return { root, path: relativeTo(path, root) }
}

/** What happened, for the one who clicked: null when it went where it was asked. */
export type Opened = null | 'shown' | 'failed'

/**
 * Opens a file or folder of a chat's folder the way asked. A way that doesn't fit falls back
 * to Files: a folder has no page, a source file no picture. A folder is shown in Files' tree
 * on a click and in Explorer/Finder on Shift+click or Ctrl+click.
 */
export async function openFile(file: OpenFile, target: OpenTarget): Promise<Opened> {
  const full = joinPath(file.root, file.path)
  const calls = shell()
  // Words that name another file open nothing outside the app: the real file is shown.
  if (file.masked && (target === 'system' || target === 'browser')) return openFile(file, 'reveal')
  if (target === 'reveal') {
    if (!calls?.revealProjectFile) return 'failed'
    return calls.revealProjectFile(full, file.root).then(
      () => null,
      () => 'failed',
    )
  }
  // A folder is never opened by an app (on macOS an app is a folder): it is shown.
  if (target === 'system' && file.dir) return openFile(file, 'reveal')
  if (target === 'system') {
    if (!calls?.openProjectFile) return 'failed'
    const said = await calls.openProjectFile(full, file.root).catch(() => 'failed')
    // The desktop decides what opens; anything else it shows in its folder ('shown').
    return said === 'shown' ? 'shown' : said ? 'failed' : null
  }
  if (target === 'browser' && !file.dir && browsable(file.path)) {
    // Where the app's Browser shows no local files, the default app (desktop-checked) does.
    if (!calls?.pageForProjectFile) return openFile(file, 'system')
    const url = await calls.pageForProjectFile(full, file.root).catch(() => null)
    if (!url) return openFile(file, 'reveal')
    return askPanel({ tool: 'browser', url }) ? null : 'failed'
  }
  // Files: a file opens at its line, a folder is shown open in the tree.
  const { dir, masked: _masked, ...ask } = file
  const shown: PanelAsk = dir
    ? { tool: 'files', root: ask.root, path: ask.path, dir: true }
    : { tool: 'files', ...ask }
  return askPanel(shown) ? null : 'failed'
}

/** A file in the chat's folder, clicked: the way its keys name. */
export function openFileLink(file: OpenFile, e: Keys) {
  void openFile(file, targetOf(e))
}
