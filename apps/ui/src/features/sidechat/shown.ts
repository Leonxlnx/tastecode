/**
 * Which side chats the person has before them: the ones up in the panel, and the one in the popped
 * out window while that is in front. Only the main window tells news (features/notify) and it has
 * to know both; the other window leaves its word in the storage they share.
 */
import { isMainWindow } from '../../windowKind'

const FRONT_KEY = 'yolren.sidechat.front'

const up = new Map<object, string>()
const listeners = new Set<(chat: string) => void>()
/** Called with a side chat that comes before the person. */
export const onSideShown = (listener: (chat: string) => void) => void listeners.add(listener)
const say = (chat: string) => {
  for (const listener of listeners) listener(chat)
}

const readFront = (): string | null => {
  try {
    return localStorage.getItem(FRONT_KEY)
  } catch {
    return null
  }
}
const writeFront = (chat: string | null) => {
  try {
    if (chat) localStorage.setItem(FRONT_KEY, chat)
    else localStorage.removeItem(FRONT_KEY)
  } catch {}
}

/** Up in the panel, whatever may lie over it. */
export const sidesInPanel = (): ReadonlySet<string> => new Set(up.values())
/** In the popped out window, and that one is in front. */
export const sideInWindow = (chat: string): boolean => readFront() === chat

/** A pane of the panel shows this side chat; returns what takes that back. */
export function showsInPanel(pane: object, chat: string | null): () => void {
  if (chat) {
    up.set(pane, chat)
    say(chat)
  }
  return () => void up.delete(pane)
}

/** The popped out window shows it, for as long as it is in front. */
export function showsInWindow(chat: string | null): () => void {
  const tell = () => writeFront(document.hasFocus() ? chat : null)
  const away = () => writeFront(null)
  tell()
  window.addEventListener('focus', tell)
  window.addEventListener('blur', away)
  window.addEventListener('pagehide', away)
  return () => {
    window.removeEventListener('focus', tell)
    window.removeEventListener('blur', away)
    window.removeEventListener('pagehide', away)
    away()
  }
}

if (typeof window !== 'undefined' && isMainWindow()) {
  // Left by a window that was cut off.
  writeFront(null)
  window.addEventListener('storage', (event) => {
    if (event.key === FRONT_KEY && event.newValue) say(event.newValue)
  })
}
