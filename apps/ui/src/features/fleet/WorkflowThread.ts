import { createLocal } from '../../engine/chat/local'

/**
 * The server's thread for one of this window's chats. A chat started here keeps the id the
 * window gave it, and the server's own is remembered beside it (engine/chat/local.ts); any
 * other chat already goes by the server's id. Read as it's needed: a new chat gets its thread
 * a moment after it's shown.
 */
export function threadOfChat(chat: string): string {
  try {
    return createLocal(localStorage).aliased(chat) ?? chat
  } catch {
    return chat
  }
}

/** The other way: which of these chats the server's thread is. */
export function chatOfThread<T extends { id: string }>(
  thread: string,
  chats: readonly T[],
): T | undefined {
  try {
    const local = createLocal(localStorage)
    return chats.find(({ id }) => (local.aliased(id) ?? id) === thread)
  } catch {
    return chats.find(({ id }) => id === thread)
  }
}
