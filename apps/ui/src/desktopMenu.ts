/**
 * The desktop app's menu items that have no key in this interface: the shell's bridge posts
 * them to the window as a message (apps/desktop/src/luneri-menu.ts, LUNERI_PAGE_COMMANDS;
 * the names here must match). Items whose command has a key arrive as that key press instead,
 * and items for commands the interface doesn't have are left out of the menu.
 */
import type { Chat } from './chats'
import type { Pages } from './PageTabs'

export const MENU_COMMANDS = [
  'focusComposer',
  'previousChat',
  'nextChat',
  'toggleSessionPin',
  'newProject',
  'openPullRequests',
  'archiveSession',
  'toggleFastMode',
  'toggleDesignMode',
  'switchProject',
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

/** The chat box whose Creatify the menu's Toggle Creatify flips, for the page that's up: the
    chat's (`chat`, its id), New chat's (null), or none (undefined) where no chat box can be
    reached: another page, or the page hidden behind the wide right panel. */
export function creatifyBoxOf(
  page: string,
  chat: string | null,
  hidden: boolean,
): string | null | undefined {
  if (hidden) return undefined
  if (page === 'new-chat') return null
  return chat ?? undefined
}

/** The project picker the menu's Switch Project opens: the project chip of the shown page's
    chat box (New chat's; an open chat's project is fixed, so its chip is off), unless the
    first-run sheet is up on that page. */
export function shownProjectChip(root: ParentNode | null | undefined): HTMLButtonElement | null {
  const page = root?.querySelector('.yl-page[data-on]')
  if (!page || page.querySelector('.f-agentset-welcome')) return null
  const chip = page.querySelector<HTMLButtonElement>('.yl-chat__chip[aria-label^="Project:"]')
  return chip && !chip.disabled ? chip : null
}

/** Whether a chat can be archived, for its row's menu (ChatList.tsx) and the menu's Archive Chat:
    the server keeps it, it isn't archived, snoozed, pinned, in a turn or waiting for you (the
    server turns those down). The same chats can be snoozed. What goes on after its turn doesn't stand in the way. */
export function archivable(
  chat: Pick<Chat, 'archived' | 'snoozed' | 'status' | 'state'> | undefined,
  pinned: boolean,
) {
  if (chat?.archived !== false || chat.snoozed !== undefined || pinned) return false
  const at = chat.state ?? chat.status
  return at !== 'running' && at !== 'waiting'
}
