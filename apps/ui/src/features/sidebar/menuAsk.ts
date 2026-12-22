/**
 * A chat's menu, asked for from outside the sidebar (New chat shows chats too): the sidebar's list
 * owns the menu and what it does, so it is the same menu everywhere (ChatList.tsx).
 */
export interface ChatMenuAsk {
  chat: string
  /** What the menu hangs from when it was opened with the keyboard. */
  anchor: HTMLElement
  /** What has the focus again once it closes. */
  back: HTMLElement
  fromKeys: boolean
  point: { x: number; y: number } | null
  /** Rename is done where the menu was opened, not in the sidebar's row. */
  onRename: () => void
}

const listeners = new Set<(ask: ChatMenuAsk) => void>()

export function onChatMenuAsk(listener: (ask: ChatMenuAsk) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function askChatMenu(ask: ChatMenuAsk) {
  for (const listener of listeners) listener(ask)
}
