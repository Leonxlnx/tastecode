/**
 * A side chat you delete leaves the list at once and is deleted a little later, so Undo can
 * bring it back. Kept for the window, not the pane: closing the panel doesn't cut the time
 * short. A window that closes may be gone before its deletion is, so the chat is written down
 * from the start (left.ts) and marked as due then, and the main window finishes what was left.
 * A chat that was used since Delete was pressed is never deleted: when in doubt it stays.
 */
import { useSyncExternalStore } from 'react'
import type { ChatSummary } from '@yolren/contracts'
import { deleteChat } from '../../chat/store'
import { host } from '../../host'
import { chatOf, chatsLeft, clearNote, noteOf, writeNote, type Note } from './left'

export const UNDO_MS = 10_000
/** A deletion that got no answer twice is asked for again no sooner than this. */
const AGAIN_MS = 60_000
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
let noted: Note = { pressed: 0 }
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
  // Undone in another window, or used there: it stays. So does one nobody can look at now, if
  // it can't be left to the main window either.
  const leave = listed === NOT_KNOWN
  if (!note || leave || used(listed.get(gone.id), note)) {
    if (!note || !leave || !written || !overdue(gone.id)) clearNote(gone.id)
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
  noted = { pressed: Date.now(), ...(working(listed.get(chat.id)) ? { stopped: true } : {}) }
  set({ id: chat.id, title: chat.title })
  written = writeNote(chat.id, noted)
  timer = setTimeout(timeUp, UNDO_MS)
}

export function undoDelete() {
  if (going) clearNote(going.id)
  set(null)
}

/** Its deletion failed, or its window closed, and it was back in the list: opened there, it stays. */
export function openedAgain(chat: string) {
  for (const id of chatsLeft()) if (id === chat || serverId(id) === chat) clearNote(id)
}

/** No one can press its Undo any more: the main window may delete it. */
function overdue(id: string, due = 0) {
  const note = noteOf(id)
  if (!note || !writeNote(id, { ...note, due })) return false
  // It hears of what other windows write, not of its own.
  if (finishing) left.add(id)
  return true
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

/** Looks at the chat whose Undo is up as the chats are listed. */
function look() {
  if (!going) return
  const chat = listed.get(going.id)
  // The turn that was stopped is over: any that runs from now on is use.
  if (noted.stopped && chat && !working(chat)) {
    noted = { pressed: noted.pressed }
    if (written && noteOf(going.id)) writeNote(going.id, noted)
  }
  // At work again before the time for Undo is up: it is back at once.
  if (!noted.stopped && used(chat, noted)) deleteNow()
}

host.on((message) => {
  if (message.type === 'engine.state') {
    online = message.state === 'open'
    if (!online) listed = NOT_KNOWN
  } else if (message.type === 'chat.list') {
    if (online) {
      listed = new Map(message.chats.map((chat) => [chat.id, chat]))
      look()
    }
    if (left.size) settle()
  } else if (message.type === 'chat.deleted') {
    const id = asked.get(message.chat) ?? message.chat
    const ours = asked.delete(message.chat)
    // Gone, or refused: then it is back in the list with the reason, and isn't tried again.
    if (!message.lost) return clearNote(id)
    // No answer came. It is settled as the chats are listed again, from the second time on
    // no sooner than a while after.
    if (!ours) return
    overdue(id, unanswered.has(id) ? Date.now() + AGAIN_MS : 0)
    unanswered.add(id)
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
    // Its own window has it still, or it was asked for already: written down until answered.
    if (note?.due === undefined || [...asked.values()].includes(id)) continue
    const early = note.due - Date.now()
    if (early > 0) {
      next = Math.min(next, early)
      continue
    }
    const chat = listed.get(id) ?? listed.get(serverId(id) ?? '')
    if (!chat) continue
    if (used(chat, note)) clearNote(id)
    else ask(chat.id, id)
  }
  // Never longer than it can take: the clock may have been set back since.
  if (next < Infinity) waiting = setTimeout(settle, Math.min(next, AGAIN_MS))
}

/** The main window's part: deletes what a window that closed had still to delete. */
export function finishDeletions() {
  finishing = true
  for (const id of chatsLeft()) {
    // From an app that went without a word (a crash): perhaps undone, and that got lost.
    const note = noteOf(id)
    if (!note || (note.due === undefined && Date.now() - note.pressed > AGAIN_MS)) clearNote(id)
    else left.add(id)
  }
  settle()
  window.addEventListener('storage', (e) => {
    const id = chatOf(e.key)
    if (id === undefined) return
    left.add(id)
    settle()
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
