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

/** What the server last said of a chat's waiting messages, and what became of those that left. */
type Told = {
  items: string[]
  steer: boolean
  held: boolean | undefined
  /** `held` is this window's word: it asked for the Stop, whose hold has not come yet. */
  asked?: true
  /** Those that left the server's list and whose turn has not started: on their way to the
      agent, or taken back in another window. */
  away: Set<string>
  /** One of them is in the list again without a turn, so the agent did not take it. The server
      does not try again by itself, though it holds nothing: they go once you send. */
  back: boolean
}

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
  /** Locally pending unsent items shown as queued (after server-queued items). */
  localItems?: (chat: C) => readonly string[]
  /** Whether a Stop holds those until you send again. */
  holds?: (chat: C) => boolean
}) {
  const { request, emit, chatOf, flush, note, why, localItems, holds } = deps
  /** Chats for which local-only queue updates were emitted before any server `thread.queue`. */
  const emittedLocal = new Set<string>()

  /** The server's list of a chat's waiting messages, as the window takes it. */
  function tell(chat: C, items: readonly QueuedTurn[], steer: boolean, held?: boolean) {
    const now = items.map((item) => item.id)
    const was = told.get(chat.ui)
    const away = was?.away ?? new Set<string>()
    const returned = now.filter((id) => away.delete(id))
    // One that is taken back here goes nowhere.
    const left = was?.items.filter((id) => !now.includes(id) && !taking.has(id)) ?? []
    for (const id of left) away.add(id)
    const stays = was?.held === false && was.back && left.length === 0 && now.length > 0
    const back = held === false && (stays || (returned.length > 0 && !chat.mirror.running))
    const said = { items: now, steer, held, away, back }
    told.set(chat.ui, said)
    say(chat, said)
  }

  /** What the server last said of each chat's waiting messages. */
  const told = new Map<string, Told>()
  /** Those being taken back in this window. */
  const taking = new Set<string>()
  function say(chat: C, said: Told) {
    // Of those it lists the server says it: it may send them while others are held here.
    const ownWord = said.items.length > 0 && said.held !== undefined
    const held = (!ownWord && holds?.(chat)) || said.back || said.held
    const extra = localItems?.(chat).filter((id) => !said.items.includes(id)) ?? []
    const items = extra.length > 0 ? [...said.items, ...extra] : said.items
    emittedLocal.delete(chat.ui)
    emit({
      type: 'chat.queue',
      chat: chat.ui,
      items,
      steer: said.steer,
      // Whether they wait for you, where the server says.
      ...(held === undefined ? {} : { held }),
    })
  }

  /** Re-emits `chat.queue` when locally pending queued items change. */
  function refreshLocal(chat: C) {
    const said = told.get(chat.ui)
    if (said) return say(chat, said)
    const local = localItems?.(chat) ?? []
    if (local.length > 0) emittedLocal.add(chat.ui)
    else if (!emittedLocal.delete(chat.ui)) return
    const held = local.length > 0 && holds?.(chat)
    emit({
      type: 'chat.queue',
      chat: chat.ui,
      items: [...local],
      steer: false,
      ...(held ? { held } : {}),
    })
  }

  /** Whether the server sends a chat's waiting messages by itself: no Stop holds them, and the
      agent did not turn the last one away. False where the server doesn't say. */
  const goes = (chat: C) => {
    const said = told.get(chat.ui)
    return said?.held === false && !said.back
  }
  /** Whether a chat's waiting messages go only once you send again. */
  const rests = (chat: C) => {
    const said = told.get(chat.ui)
    return said !== undefined && said.items.length > 0 && (said.held === true || said.back)
  }
  /** The one that goes next of those the server lists. */
  const first = (chat: C) => told.get(chat.ui)?.items[0]
  const lists = (chat: C, item: string) => told.get(chat.ui)?.items.includes(item) === true
  const away = (chat: C): string[] => [...(told.get(chat.ui)?.away ?? [])]

  /** A turn started: what was on its way is there. Gives what that was. */
  function began(chat: C): string[] {
    const said = told.get(chat.ui)
    const were = away(chat)
    said?.away.clear()
    if (said?.back) {
      said.back = false
      say(chat, said)
    }
    return were
  }

  /** These are on their way no longer, though no turn started for them. */
  function settled(chat: C, items: readonly string[]) {
    const said = told.get(chat.ui)
    for (const id of items) said?.away.delete(id)
  }

  /** No turn runs or starts, the server says: nothing is on its way, and what still waits does so
      until you send again. */
  function nothingStarts(chat: C) {
    const said = told.get(chat.ui)
    if (!said) return
    said.away.clear()
    if (said.held !== false || said.back || said.items.length === 0) return
    said.back = true
    say(chat, said)
  }

  /** The window asked to stop the chat: the server holds what waits on every Stop, so they
      wait for you from now, not once its hold arrives. Only where the server says `held`. */
  function stopping(chat: C) {
    const said = told.get(chat.ui)
    if (!said || said.held !== false || said.items.length === 0) return
    const stopped: Told = { ...said, held: true, asked: true }
    told.set(chat.ui, stopped)
    say(chat, stopped)
  }

  /** The Stop was refused: back to what the server last said. */
  function stopRefused(chat: C) {
    const said = told.get(chat.ui)
    if (!said) return
    if (said.asked) {
      said.held = false
      delete said.asked
    }
    say(chat, said)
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
    taking.add(item)
    try {
      await request('thread.deleteQueuedTurn', { threadId, queuedTurnId: item })
      // Gone from the server's list: its row goes at once (the list's own push says so too).
      chat.mirror.removeItem(item)
      flush(chat)
      emit({ type: 'chat.unqueued', id, ok: true })
    } catch (error) {
      note(chat, notTakenBack(why(error)))
      emit({ type: 'chat.unqueued', id, ok: false, error: why(error) })
    } finally {
      taking.delete(item)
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
    refreshLocal,
    steer,
    handle,
    stopping,
    stopRefused,
    goes,
    rests,
    first,
    lists,
    away,
    began,
    settled,
    nothingStarts,
    canSteer: (chat: C) => told.get(chat.ui)?.steer === true,
  }
}
