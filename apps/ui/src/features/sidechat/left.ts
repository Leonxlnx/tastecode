/**
 * The side chats whose deletion isn't done yet (later.ts), written down for all windows of the app:
 * one entry a chat, so they never write over each other's.
 */
export const UNDO_MS = 10_000

const LEFT = 'yolren.sidechat.deleting.'

export type Note = {
  /** When its Undo ends. */
  until: number
  /** When Delete was pressed. */
  pressed: number
  /** It was working then: that turn was stopped with the press. */
  stopped?: true
}

/** The chat an entry of the storage is about, if it is one of these. */
export const chatOf = (key: string | null) =>
  key?.startsWith(LEFT) ? key.slice(LEFT.length) : undefined

export function noteOf(chat: string): Note | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(LEFT + chat) ?? 'null')
    // The first ones held only when Undo ends.
    if (typeof kept === 'number') return { until: kept, pressed: kept - UNDO_MS }
    const { until, pressed, stopped } = (kept ?? {}) as Partial<Note>
    if (typeof until !== 'number' || typeof pressed !== 'number') return null
    return { until, pressed, ...(stopped ? { stopped } : {}) }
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
