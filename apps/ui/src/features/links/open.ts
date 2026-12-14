/**
 * Where a link in a reply goes when it's clicked (the user's rules):
 * - a web address opens in the app's own browser (the right panel's Browser, the first one,
 *   made if there's none); Ctrl+click (⌘+click on a Mac) opens it in the system's browser.
 *   An address the app's browser doesn't load (http to another machine, mailto) always goes
 *   to the system's.
 * - a file in the chat's folder opens in the panel's Files, at its line; Shift+click shows
 *   it in Explorer or Finder.
 *
 * The panel is asked the way the agent's browser asks it (panel/AgentBrowser.ts): whoever
 * holds the panel brings the tool up, and the pane that's up takes the ask, once.
 */
import { useEffect, useRef, useSyncExternalStore, type MouseEvent } from 'react'
import { host } from '../../host'
import { joinPath } from '../../paths'
import { webLinkKind } from './refs'

const MAC = /Mac|iP/.test(navigator.platform)

/** A file to open in the panel's Files: its folder, its path there, where in it. */
export type FileAsk = { root: string; path: string; line?: number; col?: number }

export type PanelAsk = { tool: 'browser'; url: string } | ({ tool: 'files' } & FileAsk)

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

/** A file in the chat's folder, clicked. */
export function openFileLink(file: FileAsk, e: Pick<MouseEvent, 'shiftKey'>) {
  if (e.shiftKey) {
    void shell()
      ?.revealProjectFile?.(joinPath(file.root, file.path), file.root)
      .catch(() => {})
    return
  }
  askPanel({ tool: 'files', ...file })
}
