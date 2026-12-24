/**
 * How long each step of a turn took (`Item.durationMs`), for every agent. Some report it for some
 * of their steps, most for none, and the log keeps no times of its own: a chat opened again could
 * not say which step took four minutes. So a finished step without one gets it here, from its
 * start as it came in. Time the chat waited for the user's answer is none of the step's; a step
 * still running when the chat is opened again is counted from that answer, so it says when it came.
 */
import type { DomainEvent, Item } from '@harness/contracts'

type StepEvent = Extract<DomainEvent, { type: 'item.started' | 'item.completed' }>

type Chat = {
  /** The steps under way: when each began, and how long the chat had waited for the user by then. */
  steps: Map<string, { at: number; waited: number }>
  /** Approvals and questions the user has not answered. */
  asks: Set<string>
  /** Since when one of them is open. */
  asksSince: number
  waited: number
}

/** A helper's call says itself how long the helper worked. */
const isStep = (item: Item) =>
  !item.subagent &&
  (item.type === 'command' || item.type === 'file_change' || item.type === 'tool_call')

export class StepTimes {
  readonly #chats = new Map<string, Chat>()
  /** What each event was handed on as: one that could not be saved comes again (unsaved-events.ts). */
  readonly #handed = new WeakMap<DomainEvent, DomainEvent>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Takes in an event of a chat (not its streamed text) and hands it on, a finished step's with
      the time it took and an approval's answer with its time. */
  timed(threadId: string, event: DomainEvent): DomainEvent {
    const before = this.#handed.get(event)
    if (before) return before
    const timed = this.#timed(threadId, event)
    this.#handed.set(event, timed)
    return timed
  }

  #timed(threadId: string, event: DomainEvent): DomainEvent {
    if (event.type === 'item.started' || event.type === 'item.completed')
      return isStep(event.item) ? this.#step(threadId, event) : event
    if (event.type === 'approval.requested' || event.type === 'user_input.requested') {
      const chat = this.#chat(threadId)
      if (chat.asks.size === 0) chat.asksSince = this.#now()
      chat.asks.add(event.request.id)
    } else if (event.type === 'approval.resolved' || event.type === 'user_input.resolved') {
      const chat = this.#chats.get(threadId)
      if (chat?.asks.delete(event.id) && chat.asks.size === 0)
        chat.waited += this.#now() - chat.asksSince
      if (event.type === 'approval.resolved') return { ...event, resolvedAt: this.#now() }
    } else if (
      event.type === 'turn.started' ||
      event.type === 'turn.completed' ||
      event.type === 'thread.error'
    )
      this.#chats.delete(threadId)
    return event
  }

  #step(threadId: string, event: StepEvent): DomainEvent {
    const { item } = event
    const chat = this.#chat(threadId)
    const began = chat.steps.get(item.id)
    if (item.status === 'started') {
      if (!began) chat.steps.set(item.id, { at: this.#now(), waited: this.#waited(chat) })
      return event
    }
    chat.steps.delete(item.id)
    if (!began || item.durationMs !== undefined) return event
    const durationMs = this.#now() - began.at - (this.#waited(chat) - began.waited)
    return { ...event, item: { ...item, durationMs: Math.max(0, durationMs) } }
  }

  #waited(chat: Chat): number {
    return chat.waited + (chat.asks.size > 0 ? this.#now() - chat.asksSince : 0)
  }

  #chat(threadId: string): Chat {
    let chat = this.#chats.get(threadId)
    if (!chat) {
      chat = { steps: new Map(), asks: new Set(), asksSince: 0, waited: 0 }
      this.#chats.set(threadId, chat)
    }
    return chat
  }
}
