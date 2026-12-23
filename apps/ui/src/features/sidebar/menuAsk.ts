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
  /** The chat has opened in a tab of its own: its chat box is where the focus belongs now. */
  onOpened: () => void
  /** The menu has closed, whatever was picked. */
  onClose: () => void
}

/** Opens the menu; answers whether it did (the chat may be gone). */
type Listener = (ask: ChatMenuAsk) => boolean
const listeners = new Set<Listener>()

export function onChatMenuAsk(listener: Listener) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function askChatMenu(ask: ChatMenuAsk): boolean {
  let opened = false
  for (const listener of listeners) opened = listener(ask) || opened
  return opened
}
