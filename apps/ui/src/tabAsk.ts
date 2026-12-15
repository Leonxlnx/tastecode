/**
 * Asks this window's top tabs (pages/NewDesign.tsx) to open a tab of a kind with its state:
 * the Browser pane's "Open in a tab" and a chat link's menu use it. Whoever holds the tabs
 * listens; nothing listens in a window without them (the side chat's), and the ask says so.
 */
import type { TabState } from './pageKinds'

export type TabAsk = { page: string; state?: TabState }

const listeners = new Set<(ask: TabAsk) => void>()

/** Opens a tab: false when no top tabs are there to open it. */
export function askTab(ask: TabAsk): boolean {
  if (!listeners.size) return false
  for (const listener of listeners) listener(ask)
  return true
}

/** Whether a tab can be asked for here. */
export const canAskTab = () => listeners.size > 0

/** Hears the asks until the returned function is called. */
export function onTabAsk(listener: (ask: TabAsk) => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The window message a link's native menu sends (apps/desktop luneri-channels.ts). */
const OPEN_TAB_MESSAGE = 'tastecode:open-tab'

/**
 * The web address a window message asks to open in a Browser tab, if it is that message from
 * this window's own shell (a link's Open in Tab): http and https only.
 */
export function linkTabOf(event: MessageEvent): string | undefined {
  if (event.source !== window) return undefined
  const data: unknown = event.data
  if (!data || typeof data !== 'object') return undefined
  const { type, url } = data as { type?: unknown; url?: unknown }
  if (type !== OPEN_TAB_MESSAGE || typeof url !== 'string') return undefined
  return url.length <= 4096 && /^https?:\/\//i.test(url) ? url : undefined
}
