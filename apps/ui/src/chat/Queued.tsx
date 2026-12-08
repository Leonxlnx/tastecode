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
import { useRef, useState, useSyncExternalStore } from 'react'
import type { ChatItem } from '@yolren/contracts'
import { host, request } from '../host'
import { PencilIcon, SendIcon } from '../icons'
import { ChevronIcon, CloseIcon } from '../pages/NavIcons'
import { Act } from './items'
import type { Row } from './rows'
import '../styles/features/chatflow.css'

// Holds what the host said outside React: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

type Said = Extract<ChatItem, { kind: 'user' }>

/** A chat's waiting messages by their items' ids, in the order they go; `steer`: one can go
    to the agent now. */
export type Queue = { items: readonly string[]; steer: boolean }

const NONE: Queue = { items: [], steer: false }
const queues = new Map<string, Queue>()
const listeners = new Set<() => void>()

host.on((message) => {
  if (message.type !== 'chat.queue') return
  queues.set(message.chat, { items: message.items, steer: message.steer })
  for (const listener of listeners) listener()
})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** A chat's waiting messages, as the host last said. */
export const useQueue = (chat: string) =>
  useSyncExternalStore(subscribe, () => queues.get(chat) ?? NONE)

const waiting = (row: Row): row is Extract<Row, { kind: 'item' }> & { item: Said } =>
  row.kind === 'item' && row.item.kind === 'user' && row.item.queued === true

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

/** What a waiting message's note says: the designer's while the turn runs; after a Stop,
    that it waits for you. */
export const waitNote = (working: boolean) =>
  working ? 'Goes when this turn ends' : 'Goes when you send again'

const wordsOf = (item: Said) =>
  item.parts.map((part) => ('text' in part ? part.text : '')).join('')

/** Puts words at the start of a chat's box, before what's typed there, as typing would (the
    box's ↑ puts your last message back the same way), and leaves you in it. */
function putInBox(box: HTMLElement, words: string) {
  const typed = (box.textContent ?? '').trim() !== '' || box.querySelector('.yl-inline') !== null
  box.focus({ preventScroll: true })
  const start = document.createRange()
  start.setStart(box, 0)
  start.collapse(true)
  const selection = getSelection()
  selection?.removeAllRanges()
  selection?.addRange(start)
  document.execCommand('insertText', false, typed ? `${words}\n\n` : words)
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
  const place = queue.items.indexOf(item.id)
  const listed = place >= 0
  const plain = item.parts.every((part) => 'text' in part)

  const takeBack = async (then?: () => void) => {
    if (busy) return
    setBusy(true)
    const { ok } = await request(
      (id) => ({ type: 'chat.unqueue', id, chat, item: item.id }),
      'chat.unqueued',
    )
    setBusy(false)
    // Not taken back (it went to the agent meanwhile): the chat says so, and no copy is made.
    if (ok) then?.()
  }

  const edit = () => {
    // The box is this chat's: found now, while the message is still in the chat.
    const box = root.current
      ?.closest('.yl-thread')
      ?.querySelector<HTMLElement>('.yl-chat__field')
    const words = wordsOf(item)
    void takeBack(() => {
      if (box?.isConnected) putInBox(box, words)
    })
  }

  const move = (direction: 'up' | 'down') =>
    host.send({ type: 'chat.moveQueued', chat, item: item.id, direction })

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
      {listed && place > 0 && (
        <Act label="Move up" hints={hints} onClick={() => move('up')}>
          <ChevronIcon size={14} className="f-chatflow-up" />
        </Act>
      )}
      {listed && place < queue.items.length - 1 && (
        <Act label="Move down" hints={hints} onClick={() => move('down')}>
          <ChevronIcon size={14} />
        </Act>
      )}
      {listed && (
        <Act label="Remove" hints={hints} onClick={() => void takeBack()}>
          <CloseIcon size={14} />
        </Act>
      )}
    </div>
  )
}
