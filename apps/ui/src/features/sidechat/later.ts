/**
 * A side chat you delete leaves the list at once and is deleted a little later, so Undo can
 * bring it back. Kept for the window, not the pane: closing the panel doesn't cut the time
 * short. A window that closes may be gone before its deletion is, so the chat is written down
 * from the start (left.ts), and the main window finishes what was left. A chat that was used
 * since Delete was pressed is never deleted: when in doubt it stays.
 */
import { useSyncExternalStore } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { deleteChat } from '../../chat/store'
import { host } from '../../host'
import { chatOf, clearNote, noteOf, UNDO_MS, writeNote, type Note } from './left'

export { UNDO_MS }

/** A window in the back is late with its timers: until then its Undo may still be pressed. */
const LATE_MS = 60_000
/** An agent still writes to its log a little after a turn, and as the app closes. */
const TAIL_MS = 5_000
/** The windows hear of a turn's start a moment apart. */
const APART_MS = 1_000
/** Where the engine keeps which chat of a window is which of the server's (engine/chat/local.ts). */
const ALIASES = 'tastecode.ui.chatAliases'

type Listed = ReadonlyMap<string, ChatSummary>
/** The line to the server went, and the chats weren't listed again since. */
const NOT_KNOWN: Listed = new Map()
/** The chats as the server listed them last. */
let listed: Listed = new Map()
let online = true

const working = (chat: ChatSummary | undefined) =>
  chat?.state === 'running' || chat?.state === 'waiting'

/**
 * Whether a chat was used since Delete was pressed. Its `updated` is when a turn of it last began or
 * ended, or its agent last wrote to its log. Opening it moves that not at all, and a start of the
 * server only where the app closed in the middle of a turn: that chat stays then. Within the time
 * for Undo it says nothing (a stopped turn ends in it), but a chat at work does, and one that a
 * message is sent to in the app has its note cleared at once (chat/store.ts).
 */
function used(chat: ChatSummary | undefined, { pressed, stopped }: Note) {
  if (!chat) return false
  if (chat.updated > pressed + UNDO_MS + TAIL_MS) return true
  // A turn that is still being stopped began before the press.
  return working(chat) && !(stopped && chat.updated <= pressed + APART_MS)
}

type Going = { id: string; title: string }
let going: Going | null = null
let noted: Note = { until: 0, pressed: 0 }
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
  const note = written ? noteOf(gone.id) : noted
  // Undone in another window, or used there: it stays.
  if (!note || used(listed.get(gone.id), note)) {
    clearNote(gone.id)
    return set(null)
  }
  // Out of the chats first: with `going` cleared before, its row would come back for a moment.
  ask(gone.id, gone.id)
  set(null)
}

function timeUp() {
  // Undo stays until it is known what happened in the chat meanwhile.
  if (listed === NOT_KNOWN) timer = setTimeout(timeUp, APART_MS)
  else deleteNow()
}

export function deleteLater(chat: Going) {
  deleteNow()
  const pressed = Date.now()
  const stopped = working(listed.get(chat.id))
  noted = { until: pressed + UNDO_MS, pressed, ...(stopped ? { stopped } : {}) }
  set({ id: chat.id, title: chat.title })
  written = writeNote(chat.id, noted)
  timer = setTimeout(timeUp, UNDO_MS)
}

export function undoDelete() {
  if (going) clearNote(going.id)
  set(null)
}

/** No one can press its Undo any more: it is due at once. */
function overdue(id: string) {
  const note = noteOf(id)
  return !!note && writeNote(id, { ...note, until: Date.now() - LATE_MS })
}

// The main window hears of what is left, or finds it at its next start.
window.addEventListener('pagehide', () => {
  if (written && going && overdue(going.id)) set(null)
  else deleteNow()
  // Asked for, and not heard about: it may not have got through.
  for (const id of asked.values()) overdue(id)
})

/** The chats asked for under the server's id, and the id they were written down with. */
const asked = new Map<string, string>()
/** Those whose deletion was asked for and got no answer. */
const unanswered = new Set<string>()

function ask(chat: string, id: string) {
  asked.set(chat, id)
  deleteChat(chat)
}

/** The main window's part (`finishDeletions`): what is written down, and looked at again. */
const left = new Set<string>()
let finishing = false
let waiting: ReturnType<typeof setTimeout> | undefined

host.on((message) => {
  if (message.type === 'engine.state') {
    online = message.state === 'open'
    if (!online) listed = NOT_KNOWN
  } else if (message.type === 'chat.list') {
    if (online) listed = new Map(message.chats.map((chat) => [chat.id, chat]))
    // It rested and is at work again before the time for Undo is up: it is back at once.
    if (going && !noted.stopped && used(listed.get(going.id), noted)) deleteNow()
    if (left.size) settle()
  } else if (message.type === 'chat.deleted') {
    const id = asked.get(message.chat) ?? message.chat
    const ours = asked.delete(message.chat)
    // Gone, or refused: then it is back in the list with the reason, and isn't tried again.
    if (!message.lost) return clearNote(id)
    // No answer came. It is settled as the chats are listed again, from the second time on
    // no sooner than a while after.
    const note = ours ? noteOf(id) : null
    if (!note) return
    if (unanswered.has(id)) writeNote(id, { ...note, until: Date.now() })
    else overdue(id)
    unanswered.add(id)
    if (finishing) left.add(id)
  }
})

/** The server's id of a chat another window started, which this one may not have heard of. */
function serverId(id: string): string | undefined {
  try {
    const pairs: unknown = JSON.parse(localStorage.getItem(ALIASES) ?? '[]')
    const pair: unknown = Array.isArray(pairs)
      ? pairs.find((one) => Array.isArray(one) && one[0] === id)
      : undefined
    return Array.isArray(pair) && typeof pair[1] === 'string' ? pair[1] : undefined
  } catch {
    return undefined
  }
}

/** Deletes what is due of what was left, and comes back for what isn't yet. */
function settle() {
  clearTimeout(waiting)
  let next = Infinity
  for (const id of left) {
    const note = noteOf(id)
    if (!note) left.delete(id)
    // Asked for already: it stays written down until that is answered.
    if (!note || [...asked.values()].includes(id)) continue
    const early = note.until + LATE_MS - Date.now()
    if (early > 0) {
      next = Math.min(next, early)
      continue
    }
    const chat = listed.get(id) ?? listed.get(serverId(id) ?? '')
    if (!chat) continue
    if (used(chat, note)) clearNote(id)
    else ask(chat.id, id)
  }
  // Never longer than a note is young: the clock may have been set back since.
  if (next < Infinity) waiting = setTimeout(settle, Math.min(next, UNDO_MS + LATE_MS))
}

/** The main window's part: deletes what a window that closed had still to delete. */
export function finishDeletions() {
  finishing = true
  const note = (key: string | null) => {
    const id = chatOf(key)
    if (id !== undefined) left.add(id)
    return id !== undefined
  }
  try {
    for (let i = 0; i < localStorage.length; i += 1) note(localStorage.key(i))
  } catch {
    // No storage: nothing was written down.
  }
  settle()
  window.addEventListener('storage', (e) => {
    if (note(e.key)) settle()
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
