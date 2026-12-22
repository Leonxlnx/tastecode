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
    first start is up. */
export function shownProjectChip(root: ParentNode | null | undefined): HTMLButtonElement | null {
  const page = root?.querySelector('.yl-page[data-on]')
  // The first start's dialog lies over the page.
  if (!page || document.querySelector('dialog.f-onboard[open]')) return null
  const chip = page.querySelector<HTMLButtonElement>('.yl-chat__chip[aria-label^="Project:"]')
  return chip && !chip.disabled ? chip : null
}

/** Whether the menu's Archive Chat archives this chat: when its row's menu offers Archive
    (ChatList.tsx): the server keeps it, it isn't archived, pinned, working or waiting for you. */
export function archivable(chat: Pick<Chat, 'archived' | 'status'> | undefined, pinned: boolean) {
  return (
    chat?.archived === false && !pinned && chat.status !== 'running' && chat.status !== 'waiting'
  )
}
