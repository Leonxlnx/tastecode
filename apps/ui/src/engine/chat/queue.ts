/**
 * Your messages that wait while a turn runs (`chat.queue`, `chat.unqueue`, `chat.moveQueued`,
 * `chat.steer`), on the server's queue: `thread.queue` says what waits and in which order,
 * `thread.deleteQueuedTurn` takes one back, `thread.moveQueuedTurn` moves one a place, and
 * `thread.steerQueuedTurn` hands one to the agent now. The classic client does the same from
 * its queue above the chat box (apps/web App.tsx, deleteQueuedTurn, moveQueuedTurn,
 * steerQueuedTurn). A waiting message is its own row in the chat (the mirror's `queued`);
 * this says the order the rows go in, and whether one can go now.
 */
import type { QueueClientMessage } from '@yolren/contracts'
import type { QueuedTurn } from '../core/dev'
import type { Connection, Emit } from '../core/types'
import type { ChatMirror } from './mirror'

/** A message that couldn't be taken back (it went to the agent meanwhile, say). New. */
export const notTakenBack = (why: string) => `That message couldn’t be taken back: ${why}`
/** A waiting message that couldn't be moved. New. */
export const notMoved = (why: string) => `That message couldn’t be moved: ${why}`
/** A waiting message the agent couldn't be handed now. It stays where it waits. New. */
export const notSteered = (why: string) =>
  `That message couldn’t go to the agent now: ${why}. It waits its turn.`

/** What the queue needs of an opened chat. */
export type Queued = { ui: string; thread: string | undefined; mirror: ChatMirror }

export function createQueue<C extends Queued>(deps: {
  request: Connection['request']
  emit: Emit
  /** An opened chat, by the window's id. */
  chatOf: (ui: string) => C | undefined
  /** Tells the window what changed in a chat now. */
  flush: (chat: C) => void
  /** A line of the engine's own in a chat. */
  note: (chat: C, text: string) => void
  why: (error: unknown) => string
}) {
  const { request, emit, chatOf, flush, note, why } = deps
  /** Whether each chat's agent can be handed a waiting message now, as the server last said. */
  const steerable = new Map<string, boolean>()

  /** The server's list of a chat's waiting messages, as the window takes it. */
  function tell(chat: C, items: readonly QueuedTurn[], steer: boolean, held?: boolean) {
    steerable.set(chat.ui, steer)
    const said = { items: items.map((item) => item.id), steer, held }
    told.set(chat.ui, said)
    say(chat, said)
  }

  /** What the server last said of each chat's waiting messages. */
  const told = new Map<string, { items: string[]; steer: boolean; held: boolean | undefined }>()
  function say(chat: C, said: { items: string[]; steer: boolean; held: boolean | undefined }) {
    emit({
      type: 'chat.queue',
      chat: chat.ui,
      items: said.items,
      steer: said.steer,
      // Whether a Stop holds them, where the server says.
      ...(said.held === undefined ? {} : { held: said.held }),
    })
  }

  /** Whether the server sends a chat's waiting messages by itself: no Stop holds them. False
      where the server doesn't say. */
  const goes = (chat: C) => told.get(chat.ui)?.held === false

  /** The window asked to stop the chat: the server holds what waits on every Stop, so they
      wait for you from now, not once its hold arrives. Only where the server says `held`. */
  function stopping(chat: C) {
    const said = told.get(chat.ui)
    if (!said || said.held !== false || said.items.length === 0) return
    say(chat, { ...said, held: true })
  }

  /** The Stop was refused: back to what the server last said. */
  function stopRefused(chat: C) {
    const said = told.get(chat.ui)
    if (said) say(chat, said)
  }

  /** Hands a waiting message to the agent now. Refused, it goes on waiting (the server puts
      it back), and the chat says why. */
  async function steer(chat: C, item: string): Promise<void> {
    const threadId = chat.thread
    if (!threadId) return
    try {
      await request('thread.steerQueuedTurn', { threadId, queuedTurnId: item })
    } catch (error) {
      note(chat, notSteered(why(error)))
    }
  }

  async function unqueue(id: string, chat: C | undefined, item: string) {
    const threadId = chat?.thread
    if (!chat || !threadId) return emit({ type: 'chat.unqueued', id, ok: false })
    try {
      await request('thread.deleteQueuedTurn', { threadId, queuedTurnId: item })
      // Gone from the server's list: its row goes at once (the list's own push says so too).
      chat.mirror.removeItem(item)
      flush(chat)
      emit({ type: 'chat.unqueued', id, ok: true })
    } catch (error) {
      note(chat, notTakenBack(why(error)))
      emit({ type: 'chat.unqueued', id, ok: false, error: why(error) })
    }
  }

  async function move(chat: C | undefined, item: string, direction: 'up' | 'down') {
    const threadId = chat?.thread
    if (!chat || !threadId) return
    try {
      // The server tells the new order itself (`thread.queue`).
      await request('thread.moveQueuedTurn', { threadId, queuedTurnId: item, direction })
    } catch (error) {
      note(chat, notMoved(why(error)))
    }
  }

  function handle(message: QueueClientMessage) {
    const chat = chatOf(message.chat)
    const item = String(message.item)
    switch (message.type) {
      case 'chat.unqueue':
        return void unqueue(String(message.id), chat, item)
      case 'chat.moveQueued':
        return void move(chat, item, message.direction === 'up' ? 'up' : 'down')
      case 'chat.steer':
        return void (chat ? steer(chat, item) : undefined)
    }
  }

  return {
    tell,
    steer,
    handle,
    stopping,
    stopRefused,
    goes,
    canSteer: (chat: C) => steerable.get(chat.ui) === true,
  }
}
