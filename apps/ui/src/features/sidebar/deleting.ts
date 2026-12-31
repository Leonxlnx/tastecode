/**
 * Deleting chats from the lists, one or two hundred. They leave every list at once, together, and
 * one Undo in the sidebar's line brings all of them back. Only once nobody can press it any more
 * are they deleted, a few at a time, so neither the window nor the chats that go on notice.
 *
 * What is still to delete is written down from the start: a window that closes before its turn
 * came finishes it at its next start. A chat that was used meanwhile (from a phone, another
 * window) stays, and one the server keeps comes back into the list with the reason, said once for
 * all of them.
 */
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { deleteChat, onChatsTold, setLeaving, stopChat, toldChat } from '../../chat/store'
import { discardCheckout, real } from '../git/where'
import { sayNotice } from './store'

/** How long Undo stays: longer than an archived chat's, as there is no other way back. */
export const DELETE_UNDO_MS = 10_000
/** How many the server is asked to delete at a time. */
export const AT_ONCE = 4
/** An agent still writes to its log a little after a turn, and as the app closes. */
const TAIL_MS = 5_000
/** The windows hear of a turn's start a moment apart. */
const APART_MS = 1_000
/** A deletion that never gets an answer doesn't hold the others up. */
const NO_ANSWER_MS = 90_000
const KEY = 'tastecode.chats.deleting'

type Going = {
  /** When Delete was pressed. */
  pressed: number
  /** It was at work then, and was told to stop. */
  stopped?: true
  /** The person was told that work in its own folder goes with it. */
  discard?: true
  /** Undo is over. */
  due?: true
}

const going = new Map<string, Going>()
/** Those whose Undo is up. `over`: it was pressed, or nobody can press it any more. */
type Offer = { ids: string[]; over: boolean }
let offered: Offer | null = null
/** Due, and not asked for yet. */
let queue: string[] = []
const asked = new Map<string, ReturnType<typeof setTimeout>>()
/** What came of those asked for since the lists last stood still. */
let kept: { title: string; why: string | undefined }[] = []
let used: string[] = []
/** Words that wait for an Undo to be over: said now they would take it away. */
let owed: string | null = null

function save() {
  try {
    if (going.size) localStorage.setItem(KEY, JSON.stringify([...going]))
    else localStorage.removeItem(KEY)
  } catch {
    // Not written down: it is deleted while the window is open, or stays.
  }
}

const isGoing = (value: unknown): value is [string, Going] =>
  Array.isArray(value) &&
  typeof value[0] === 'string' &&
  typeof (value[1] as Going | null)?.pressed === 'number'

function saved(): [string, Going][] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(all) ? all.filter(isGoing) : []
  } catch {
    return []
  }
}

const working = (chat: ChatSummary) => chat.state === 'running' || chat.state === 'waiting'

/** Whether a chat was used since Delete was pressed: then it is never deleted. Its `updated` is
    when a turn of it last began or ended, or its agent last wrote to its log. */
function wasUsed(chat: ChatSummary, { pressed, stopped }: Going) {
  if (chat.updated > pressed + DELETE_UNDO_MS + TAIL_MS) return true
  // A turn that is still being stopped began before the press.
  return working(chat) && !(stopped && chat.updated <= pressed + APART_MS)
}

export const deletedWords = (n: number) => (n === 1 ? 'Chat deleted' : `${n} chats deleted`)

const nameOf = (title: string) => {
  const letters = [...title]
  return `“${letters.length > 40 ? `${letters.slice(0, 39).join('').trimEnd()}…` : title}”`
}

/** What the sidebar says about those that are back. */
export function keptWords(kept: { title: string; why: string | undefined }[], used: string[]) {
  const words: string[] = []
  if (kept.length) {
    const whys = new Set(kept.map((one) => one.why))
    const why = whys.size === 1 ? kept[0]!.why : 'They could not all be deleted.'
    words.push(
      kept.length === 1
        ? `${nameOf(kept[0]!.title)} wasn’t deleted.`
        : `${kept.length} chats weren’t deleted.`,
      ...(why ? [why] : []),
    )
  }
  if (used.length)
    words.push(
      used.length === 1
        ? `${nameOf(used[0]!)} was used meanwhile, so it stays.`
        : `${used.length} chats were used meanwhile, so they stay.`,
    )
  return words.join(' ')
}

/** Every chat that is in no list now is one on its way out. */
const show = () => setLeaving(new Set(going.keys()))

function forget(id: string) {
  going.delete(id)
  clearTimeout(asked.get(id))
  asked.delete(id)
}

function ended(id: string, gone: boolean, why?: string) {
  if (!asked.has(id)) return
  const chat = toldChat(id)
  if (!gone) kept.push({ title: chat?.title || 'New chat', why })
  forget(id)
  next()
}

async function ask(id: string) {
  const one = going.get(id)
  asked.set(
    id,
    setTimeout(() => ended(id, false, 'The server didn’t answer.'), NO_ANSWER_MS),
  )
  if (one?.discard && real()) {
    const { ok, error } = await discardCheckout(id)
    if (!asked.has(id)) return
    if (!ok) return ended(id, false, error)
  }
  deleteChat(id, true)
}

function next() {
  while (queue.length && asked.size < AT_ONCE) {
    const id = queue.shift()!
    const chat = toldChat(id)
    const one = going.get(id)
    if (chat && one && wasUsed(chat, one)) {
      used.push(chat.title || 'New chat')
      forget(id)
    } else void ask(id)
  }
  save()
  if (queue.length || asked.size) return
  // All of them are through: the lists show what is left, once.
  show()
  const words = keptWords(kept, used)
  kept = []
  used = []
  if (!words) return
  if (offered) owed = words
  else sayNotice(words)
}

/** Undo is over for these. */
function due(ids: readonly string[]) {
  for (const id of ids) {
    const one = going.get(id)
    if (one) going.set(id, { ...one, due: true })
  }
  queue.push(...ids)
  next()
}

/**
 * Takes chats off every list and offers to take that back. `discard`: those whose own folder has
 * work nobody committed, and the person was told that it goes. `back`: Undo was pressed (`byKeys`:
 * with the keyboard in the notice), just before the chats are back.
 */
export function deleteChats(
  chats: readonly string[],
  { discard = [], back }: { discard?: readonly string[]; back?: (byKeys: boolean) => void } = {},
) {
  const ids = [...new Set(chats)].filter((id) => !going.has(id))
  if (!ids.length) return
  const pressed = Date.now()
  for (const id of ids) {
    const chat = toldChat(id)
    const stopped = !!chat && working(chat)
    // At once: it could go on writing files for as long as Undo is up.
    if (stopped) stopChat(id)
    going.set(id, {
      pressed,
      ...(stopped ? { stopped } : {}),
      ...(discard.includes(id) ? { discard: true } : {}),
    })
  }
  save()
  const mine: Offer = { ids, over: false }
  const over = () => {
    mine.over = true
    if (offered === mine) offered = null
  }
  offered = mine
  show()
  // An Undo that is up already goes with its notice, which this one takes the place of.
  sayNotice(
    deletedWords(ids.length),
    (byKeys) => {
      if (mine.over) return
      over()
      for (const id of ids) forget(id)
      save()
      back?.(byKeys)
      show()
    },
    {
      stays: DELETE_UNDO_MS,
      left: () => {
        if (!mine.over) {
          over()
          due(ids)
        }
        sayOwed()
      },
    },
  )
}

function sayOwed() {
  if (!owed || offered) return
  sayNotice(owed)
  owed = null
}

/** Listens for what comes of each, and deletes what a window that closed had still to delete. */
export function startDeleting() {
  let left = saved().filter(([id, one]) => one.due && !going.has(id))
  // Undo was up as the app went without a word (a crash): perhaps pressed, and that got lost.
  for (const [id, one] of left) going.set(id, one)
  save()
  if (left.length) show()
  onChatsTold((message: HostMessage) => {
    if (message.type === 'chat.deleted')
      return ended(
        message.chat,
        message.gone,
        message.lost ? 'The server didn’t answer.' : message.why,
      )
    if (message.type !== 'chat.list' || !left.length) return
    const here = left.map(([id]) => id)
    left = []
    // Already gone: nothing is left to ask for.
    for (const id of here) if (!toldChat(id)) forget(id)
    due(here.filter((id) => going.has(id)))
  })
  // No one can press Undo any more: the next start deletes them. Asked for now, the server might
  // hear of some and not of others.
  window.addEventListener('pagehide', () => {
    if (!offered) return
    for (const id of offered.ids) going.set(id, { ...going.get(id)!, due: true })
    save()
  })
}
