/**
 * The side chats whose deletion isn't done yet (later.ts), written down for all windows of the app:
 * one entry a chat, so they never write over each other's.
 */
const LEFT = 'yolren.sidechat.deleting.'

export type Note = {
  /** When Delete was pressed. */
  pressed: number
  /** It was working then: that turn was stopped with the press. */
  stopped?: true
  /**
   * From when on the main window may delete it (0: at once). Not there while its own window
   * still has it, with Undo or on its way: a chat whose Undo never ended stays.
   */
  due?: number
}

/** The chat an entry of the storage is about, if it is one of these. */
export const chatOf = (key: string | null) =>
  key?.startsWith(LEFT) ? key.slice(LEFT.length) : undefined

/** The chats something is written down of. */
export function chatsLeft(): string[] {
  try {
    return Object.keys(localStorage).flatMap((key) => chatOf(key) ?? [])
  } catch {
    // No storage: nothing was written down.
    return []
  }
}

export function noteOf(chat: string): Note | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(LEFT + chat) ?? 'null')
    const { pressed, stopped, due } = (kept ?? {}) as Partial<Note>
    if (typeof pressed !== 'number') return null
    return {
      pressed,
      ...(stopped ? { stopped } : {}),
      ...(typeof due === 'number' ? { due } : {}),
    }
  } catch {
    return null
  }
}

export function writeNote(chat: string, note: Note) {
  try {
    localStorage.setItem(LEFT + chat, JSON.stringify(note))
    return true
  } catch {
    return false
  }
}

/** The chat stays, or is gone. */
export function clearNote(chat: string) {
  try {
    localStorage.removeItem(LEFT + chat)
  } catch {
    // Nothing could be written there either.
  }
}
