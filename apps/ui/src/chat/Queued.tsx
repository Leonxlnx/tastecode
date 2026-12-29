/**
 * Your messages that wait while a turn runs, on TasteCode's server (the engine's
 * `chat.queue`). Each is its bubble in the chat, as the designer drew it ("Goes when this
 * turn ends"), with its own controls beside it under the pointer, where a sent message has
 * Copy, Edit and Fork:
 *
 * - Send now: hands it to the agent at once, into the turn under way (only where the agent
 *   can take that: the server's `canSteer`).
 * - Edit: takes it back and puts its words in the chat box, before what's typed there
 *   (only a message that's all words, as his Edit).
 * - Move up, Move down: the order they go in, with more than one waiting.
 * - Remove: takes it back.
 *
 * They go one per turn, in the server's order, so they're drawn together at the chat's end
 * in that order (`queuedLast`), not where each was sent. After a Stop the server holds them
 * until you send again, and the note says so.
 *
 * The classic client keeps them in a list over its chat box (apps/web ui/Composer.tsx, the
 * queue rows). Ctrl Enter (⌘Enter on a Mac) in the chat box sends to the agent at once too:
 * Composer.tsx, with `steer` on the message. Styles: styles/features/chatflow.css.
 */
import { memo, useRef, useState, useSyncExternalStore } from 'react'
import type { ChatItem, ChatPart } from '@yolren/contracts'
import { IMAGE_NOT_ATTACHED } from '../engine/chat/words'
import { handedBack } from '../features/answers/drafts'
import { insertInField } from '../features/composer/insert'
import { host, request } from '../host'
import { PencilIcon, SendIcon } from '../icons'
import { inView } from '../message'
import { ChevronIcon, CloseIcon } from '../pages/NavIcons'
import { reducedMotion } from '../pages/motion'
import { backToBox } from './backToBox'
import { Act } from './items'
import { pictureOf } from './Lightbox'
import { CONTINUE } from './resume'
import type { Row } from './rows'
import '../styles/features/chatflow.css'

// Holds what the host said outside React: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

type Said = Extract<ChatItem, { kind: 'user' }>

/** A chat's waiting messages by their items' ids, in the order they go; `steer`: one can go
    to the agent now; `left`: those the server had in its list and has no longer, so the last of
    them is the one on its way to the agent. */
export type Queue = {
  items: readonly string[]
  steer: boolean
  held?: boolean
  left?: readonly string[]
}

const NONE: Queue = { items: [], steer: false }
const queues = new Map<string, Queue>()
const listeners = new Set<() => void>()

host.on((message) => {
  if (message.type !== 'chat.queue') return
  const before = queues.get(message.chat)
  const was = before?.items ?? []
  const moved =
    was.length === message.items.length &&
    was.some((id, at) => message.items[at] !== id) &&
    was.every((id) => message.items.includes(id))
  const from = moved ? places(was) : null
  const left = [...(before?.left ?? []), ...was].filter((id) => !message.items.includes(id))
  queues.set(message.chat, {
    items: message.items,
    steer: message.steer,
    ...(message.held === undefined ? {} : { held: message.held }),
    ...(left.length > 0 ? { left } : {}),
  })
  for (const listener of listeners) listener()
  if (from) requestAnimationFrame(() => glide(from))
})

/** Where each waiting message's row is now, by its id. */
function places(ids: readonly string[]) {
  const at = new Map<string, number>()
  for (const id of ids) {
    const row = document.querySelector<HTMLElement>(
      `.yl-msg[data-queued][data-item="${CSS.escape(id)}"]`,
    )
    if (row) at.set(id, row.getBoundingClientRect().top)
  }
  return at
}

/** The rows that changed places glide there from where they were, as his lists reshuffle
    (flip.ts: 340ms on the glide curve). */
function glide(from: Map<string, number>) {
  if (reducedMotion()) return
  for (const [id, top] of from) {
    const row = document.querySelector<HTMLElement>(
      `.yl-msg[data-queued][data-item="${CSS.escape(id)}"]`,
    )
    const dy = row ? top - row.getBoundingClientRect().top : 0
    if (!row || Math.abs(dy) < 0.5) continue
    row.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], {
      duration: 340,
      easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
    })
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** A chat's waiting messages, as the host last said. */
export const useQueue = (chat: string) =>
  useSyncExternalStore(subscribe, () => queues.get(chat) ?? NONE)

const waiting = (row: Row): row is Extract<Row, { kind: 'item' }> & { item: Said } =>
  row.kind === 'item' && row.item.kind === 'user' && row.item.queued === true

/** Waiting messages in the order they'll go. One that has left the server's list is on its way,
    so before the others until its turn starts; one the server hasn't listed yet (just sent) goes
    after those it has. */
export function inOrder<T extends { id: string }>(waits: readonly T[], queue: Queue): T[] {
  const place = ({ id }: T) => {
    const at = queue.items.indexOf(id)
    if (at >= 0) return at
    return queue.left?.includes(id) ? -1 : queue.items.length
  }
  return waits.toSorted((a, b) => place(a) - place(b))
}

/**
 * The chat's rows with its waiting messages last, in the order they'll go: they go one per
 * turn, after everything that's there now. Nothing is looked through while none wait.
 */
export function queuedLast(rows: Row[], queue: Queue): Row[] {
  if (queue.items.length === 0) return rows
  const rest: Row[] = []
  const waits: Row[] = []
  for (const row of rows) (waiting(row) ? waits : rest).push(row)
  if (waits.length === 0) return rows
  // One the server hasn't listed yet (just sent) goes after those it has.
  const place = (row: Row) => {
    const at = row.kind === 'item' ? queue.items.indexOf(row.item.id) : -1
    return at < 0 ? queue.items.length : at
  }
  return rest.concat(waits.sort((a, b) => place(a) - place(b)))
}

/** Whether the chat's waiting messages wait for you to send again, rather than going when
    the agent finishes. The server says whether a Stop holds them (`held`): between two turns
    of a queue it sends, no turn runs, yet nothing waits for you. Where it does not say: none
    goes while no turn runs. */
export const waitsForYou = (working: boolean, queue: Queue) => queue.held ?? !working

/**
 * What the chat view needs of a chat's waiting messages: them in the order they'll go, whether
 * they wait for you, and the Continue among them. A hook, so the rows that take a part of it are
 * not drawn again with every piece that streams (ChatView.rows.test.tsx).
 */
export function useWaiting(items: ChatItem[], queue: Queue, working: boolean) {
  const waits = items.filter((item): item is Said => item.kind === 'user' && item.queued === true)
  return {
    queued: inOrder(waits, queue),
    held: waitsForYou(working, queue),
    goesOn: waits.find((item) => wordsOf(item) === CONTINUE)?.id,
  }
}

/** What a waiting message's note says: the designer's while the turn runs; after a Stop,
    that it waits for you. */
export const waitNote = (working: boolean) =>
  working ? 'Goes when this turn ends' : 'Goes when you send again'

const wordsOf = (item: Said) => item.parts.map((part) => ('text' in part ? part.text : '')).join('')

/** Puts words at the start of a chat's box, before what's typed there, as typing would (the
    box's ↑ puts your last message back the same way), and leaves you in it. */
function putInBox(chat: string, box: HTMLElement | null, words: string) {
  // The chat was left, or its tab put behind another one, before the server answered: the box
  // takes them when it is drawn, or where it is.
  if (!box?.isConnected || !inView(box))
    return handedBack({ type: 'chat.draft', chat, parts: [{ text: words }], why: '' })
  const typed = (box.textContent ?? '').trim() !== '' || box.querySelector('.yl-inline') !== null
  insertInField(box, typed ? `${words}\n\n` : words, 'prepend')
}

/** Takes a waiting message back from the server's queue; whether it was. Not taken back (it
    went to the agent meanwhile): the chat says so. */
export async function unqueue(chat: string, item: string): Promise<boolean> {
  const { ok } = await request((id) => ({ type: 'chat.unqueue', id, chat, item }), 'chat.unqueued')
  return ok
}

/** Whether Edit can put all of a waiting message back in the box: its words, its pictures and
    files by where they are, and a pasted one by its text. One known by its name only can't. */
export const editable = (item: Said) =>
  item.parts.every(
    (part) => 'text' in part || Boolean(part.path) || ('file' in part && part.pasted !== undefined),
  )

/** A message's parts as they are sent (and as the box takes a message handed back,
    DraftBack.tsx): each picture read from where it was saved, or, where it can't be read, by
    that path. */
export async function draftOf(chat: string, item: Said): Promise<ChatPart[]> {
  return Promise.all(
    item.parts.map(async (part): Promise<ChatPart> => {
      if ('text' in part) return { text: part.text }
      if (!('image' in part))
        return {
          file: {
            name: part.file,
            ...(part.path ? { path: part.path } : {}),
            ...(part.pasted === undefined ? {} : { text: part.pasted }),
          },
        }
      // Without a path it is all there is of it (a chat from another app), or it never went:
      // then its agent takes no pictures, and the message says that again.
      const url = part.path ? await pictureOf(chat, part.path).catch(() => null) : part.thumb
      const data = url ? /^data:([^;,]+);base64,(.*)$/.exec(url) : null
      if (data) return { image: { name: part.image, mime: data[1]!, data: data[2]! } }
      if (!part.path) return { text: ` [${part.image}] ${IMAGE_NOT_ATTACHED} ` }
      return { file: { name: part.image, path: part.path } }
    }),
  )
}

/**
 * Edit: takes a waiting message back and puts it in its chat's box (`box`). Words alone go
 * before what's typed there, as typing would; with pictures the whole message goes back as a
 * refused one does (DraftBack.tsx), after what's typed. Whether it was taken back.
 */
export async function editQueued(chat: string, item: Said, box: HTMLElement | null) {
  const plain = item.parts.every((part) => 'text' in part)
  // Read before it's taken back: nothing of it is lost if the pictures can't be.
  const parts = plain ? null : await draftOf(chat, item)
  if (!(await unqueue(chat, item.id))) return false
  if (parts) handedBack({ type: 'chat.draft', chat, parts, why: '' })
  else putInBox(chat, box, wordsOf(item))
  return true
}

const QueueMoves = memo(function QueueMoves({
  chat,
  item,
  queue,
  hints,
}: {
  chat: string
  item: Said
  queue: Queue
  hints: boolean
}) {
  const place = queue.items.indexOf(item.id)
  if (place < 0) return null
  const move = (direction: 'up' | 'down') =>
    host.send({ type: 'chat.moveQueued', chat, item: item.id, direction })

  return (
    <>
      {place > 0 && (
        <Act label="Move up" hints={hints} onClick={() => move('up')}>
          <ChevronIcon size={14} className="f-chatflow-up" />
        </Act>
      )}
      {place < queue.items.length - 1 && (
        <Act label="Move down" hints={hints} onClick={() => move('down')}>
          <ChevronIcon size={14} />
        </Act>
      )}
    </>
  )
})

/**
 * Edit, Move and Remove on a row of the waiting-messages card over the chat box (ChatView.tsx), as
 * QueuedActs has them in the thread: shown with the row's Send now, under the pointer or the
 * keys. A row after a Stop or a restart has them too.
 */
export function QueueRowActs({ chat, item }: { chat: string; item: Said }) {
  const [busy, setBusy] = useState(false)
  const queue = useQueue(chat)
  const root = useRef<HTMLSpanElement>(null)
  const run = async (take: () => Promise<boolean>) => {
    if (busy) return
    setBusy(true)
    await take()
    setBusy(false)
  }
  const edit = () => {
    // The box is this chat's: found now, while the card still holds the row.
    const box = root.current?.closest('.yl-thread')?.querySelector<HTMLElement>('.yl-chat__field')
    void run(() => editQueued(chat, item, box ?? null))
  }
  const remove = () => {
    void run(() => unqueue(chat, item.id))
    backToBox(root.current)
  }
  return (
    <span ref={root} className="yl-queue__acts" inert={busy}>
      {editable(item) && (
        <Act label="Edit" hints onClick={edit}>
          <PencilIcon size={14} />
        </Act>
      )}
      <QueueMoves chat={chat} item={item} queue={queue} hints />
      <Act label="Remove" hints onClick={remove}>
        <CloseIcon size={14} />
      </Act>
    </span>
  )
}

/**
 * A waiting message's controls (they stand where a sent one's Copy, Edit and Fork do).
 * `place`: where it is in the order (-1: not listed yet); `count`: how many wait.
 */
export function QueuedActs({
  chat,
  item,
  queue,
  hints,
}: {
  chat: string
  item: Said
  queue: Queue
  hints: boolean
}) {
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const listed = queue.items.includes(item.id)
  const plain = item.parts.every((part) => 'text' in part)

  const takeBack = async (then?: () => void) => {
    if (busy) return
    setBusy(true)
    const ok = await unqueue(chat, item.id)
    setBusy(false)
    // Not taken back (it went to the agent meanwhile): the chat says so, and no copy is made.
    if (ok) then?.()
  }

  const edit = () => {
    // The box is this chat's: found now, while the message is still in the chat.
    const box = root.current?.closest('.yl-thread')?.querySelector<HTMLElement>('.yl-chat__field')
    const words = wordsOf(item)
    void takeBack(() => putInBox(chat, box ?? null, words))
  }

  return (
    <div ref={root} className="yl-msg__acts" inert={busy}>
      {queue.steer && listed && (
        <Act
          label="Send now"
          hints={hints}
          onClick={() => host.send({ type: 'chat.steer', chat, item: item.id })}
        >
          <SendIcon size={14} />
        </Act>
      )}
      {plain && listed && (
        <Act label="Edit" hints={hints} onClick={edit}>
          <PencilIcon size={14} />
        </Act>
      )}
      <QueueMoves chat={chat} item={item} queue={queue} hints={hints} />
      {listed && (
        <Act label="Remove" hints={hints} onClick={() => void takeBack()}>
          <CloseIcon size={14} />
        </Act>
      )}
    </div>
  )
}
