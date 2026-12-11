/**
 * The desktop app's menu items that have no key in this interface: the shell's bridge posts
 * them to the window as a message (apps/desktop/src/luneri-menu.ts, LUNERI_PAGE_COMMANDS;
 * the names here must match). Items whose command has a key arrive as that key press instead,
 * and items for commands the interface doesn't have are left out of the menu.
 */
import type { Pages } from './PageTabs'

export const MENU_COMMANDS = [
  'focusComposer',
  'previousChat',
  'nextChat',
  'toggleSessionPin',
  'newProject',
  'openPullRequests',
] as const

export type MenuCommand = (typeof MENU_COMMANDS)[number]

/** The window message a command arrives as (apps/desktop/src/luneri-channels.ts). */
const MESSAGE = 'tastecode:menu'

const known = new Set<unknown>(MENU_COMMANDS)

/** The command a window message carries, if it is one from this window's own shell. */
export function menuCommandOf(event: MessageEvent): MenuCommand | undefined {
  if (event.source !== window) return undefined
  const data: unknown = event.data
  if (!data || typeof data !== 'object') return undefined
  const { type, command } = data as { type?: unknown; command?: unknown }
  return type === MESSAGE && known.has(command) ? (command as MenuCommand) : undefined
}

/** Hears the menu's commands until the returned function is called. */
export function onMenuCommand(listener: (command: MenuCommand) => void): () => void {
  const hear = (event: MessageEvent) => {
    const command = menuCommandOf(event)
    if (command) listener(command)
  }
  window.addEventListener('message', hear)
  return () => window.removeEventListener('message', hear)
}

/** The tabs with the one before (-1) or after (1) the one that's up brought up, round the
    ends, as Ctrl+Shift+Tab and Ctrl+Tab step; null with fewer than two tabs. */
export function steppedTab(pages: Pages, step: -1 | 1): Pages | null {
  if (pages.tabs.length < 2) return null
  const at = pages.tabs.findIndex((tab) => tab.id === pages.on)
  const to = pages.tabs[(at + step + pages.tabs.length) % pages.tabs.length]
  return to ? { ...pages, on: to.id } : null
}
