/**
 * A side chat you delete leaves the list at once and is deleted a little later, so Undo can
 * bring it back. Kept for the window, not the pane: closing the panel doesn't cut the time
 * short. A window that closes may be gone before its deletion is, so the chat is written down
 * from the start, and the main window finishes what was left.
 */
import { useSyncExternalStore } from 'react'
import { deleteChat } from '../../chat/store'
import { host } from '../../host'

export const UNDO_MS = 10_000

/** One entry a chat, so windows never write over each other's: when its Undo ends. */
const LEFT = 'yolren.sidechat.deleting.'
/** A window in the back is late with its timers: until then its Undo may still be pressed. */
const LATE_MS = 60_000
/** Where the engine keeps which chat of a window is which of the server's (engine/chat/local.ts). */
const ALIASES = 'tastecode.ui.chatAliases'

function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function write(id: string, until: number) {
  try {
    localStorage.setItem(LEFT + id, String(until))
    return true
  } catch {
    return false
  }
}
function clear(id: string) {
  try {
    localStorage.removeItem(LEFT + id)
  } catch {
    // Nothing could be written there either.
  }
}

type Going = { id: string; title: string }
let going: Going | null = null
let written = false
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: Going | null) {
  clearTimeout(timer)
  going = next
  for (const listener of listeners) listener()
}

function deleteNow() {
  const gone = going
  if (!gone) return
  // Undone in another window: it stays.
  if (written && read(LEFT + gone.id) === null) return set(null)
  // Out of the chats first: with `going` cleared before, its row would come back for a moment.
  deleteChat(gone.id)
  set(null)
}

export function deleteLater(chat: Going) {
  deleteNow()
  set({ id: chat.id, title: chat.title })
  written = write(chat.id, Date.now() + UNDO_MS)
  timer = setTimeout(deleteNow, UNDO_MS)
}

export function undoDelete() {
  if (going) clear(going.id)
  set(null)
}

// No one can press Undo any more: the main window hears of it, or finds it at its next start.
window.addEventListener('pagehide', () => {
  if (!going) return
  if (!written || read(LEFT + going.id) === null) return deleteNow()
  if (write(going.id, Date.now() - LATE_MS)) set(null)
  else deleteNow()
})

/** The chats asked for under the server's id, and the id they were written down with. */
const asked = new Map<string, string>()
// Gone, or refused: then it is back in the list with the reason, and isn't tried again.
host.on((message) => {
  if (message.type !== 'chat.deleted') return
  clear(asked.get(message.chat) ?? message.chat)
  asked.delete(message.chat)
})

/** The server's id of a chat another window started, which this one may not have heard of. */
function serverId(id: string): string | undefined {
  try {
    const pairs: unknown = JSON.parse(read(ALIASES) ?? '[]')
    const pair: unknown = Array.isArray(pairs)
      ? pairs.find((one) => Array.isArray(one) && one[0] === id)
      : undefined
    return Array.isArray(pair) && typeof pair[1] === 'string' ? pair[1] : undefined
  } catch {
    return undefined
  }
}

/** The main window's part: deletes what a window that closed had still to delete. */
export function finishDeletions() {
  const left = new Set<string>()
  let listed: ReadonlySet<string> = new Set()
  const note = (key: string | null) => {
    if (!key?.startsWith(LEFT)) return
    const id = key.slice(LEFT.length)
    // Asked for already: it stays written down until that is answered.
    if ([...asked.values()].includes(id)) return
    const until = read(key)
    if (until !== null && Number(until) <= Date.now() - LATE_MS) left.add(id)
  }
  const finish = () => {
    for (const id of left) {
      const chat = [id, serverId(id)].find((one) => one !== undefined && listed.has(one))
      if (chat === undefined) continue
      left.delete(id)
      if (read(LEFT + id) === null) continue
      asked.set(chat, id)
      deleteChat(chat)
    }
  }
  try {
    for (let i = 0; i < localStorage.length; i += 1) note(localStorage.key(i))
  } catch {
    // No storage: nothing was written down.
  }
  host.on((message) => {
    if (message.type !== 'chat.list') return
    listed = new Set(message.chats.map((chat) => chat.id))
    if (left.size) finish()
  })
  window.addEventListener('storage', (e) => {
    note(e.key)
    if (left.size) finish()
  })
}

export const useGoing = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => going,
  )
