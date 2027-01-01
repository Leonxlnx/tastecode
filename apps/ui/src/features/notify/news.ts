/**
 * What in the chat list is news for the person: a chat that needs them, one that is done, one that
 * stopped on an error. It compares each list with the one before, for every agent and API
 * connection alike: only what a chat's row says is read, never streamed text.
 *
 * News is told a moment after it came, and only if it still holds then: a chat whose next message
 * starts at once isn't done, an ask that is answered by itself needs nobody, and by then the list
 * says how the turn ended. What was told is over once the chat was seen, goes on, or needs nobody
 * any more.
 */
import type { ChatSummary } from '@yolren/contracts'
import { helpersAsking } from '../../chat/background-words'
import type { NewsKind } from './choices'

/** How long news waits to be true. */
export const SETTLE_MS = { needs: 400, failed: 400, done: 900 } as const
/** An agent whose helpers end begins a turn of its own within moments, and that one's end is the
    news: "Finished" waits this long for it. */
export const HELPERS_SETTLE_MS = 5_000
/** A chat that was not in the list before is news only when something just happened in it: not one
    that was imported, or came back from the archive. */
const NEW_MS = 60_000
/** An agent that calls its person usually ends its turn next: that end says less than the ping it
    would take the place of, and is no news for this long. */
export const PING_HOLDS_MS = 2 * 60_000
/** A stop ends the turn within moments: a later end is another turn's. */
const STOP_MS = 15_000

export type News = { chat: ChatSummary; kind: NewsKind }

export type NewsWatch = {
  /** The next list. `known`: the one before was a list too; without one nothing in it is new. */
  heard(was: readonly ChatSummary[], now: readonly ChatSummary[], known: boolean): void
  /** The person has this chat in front of them; `opened`: just now. */
  seen(chat: string, opened?: boolean): void
  /** The person stopped it themselves: its end is no news. */
  stopped(chat: string): void
  /** The chat's agent calls its person now (ping.ts): a note of its own, until the chat was seen. */
  pinged(chat: string): void
  /** It reached nobody: an end it kept back is told after all. */
  unpinged(chat: string): void
}

const helping = (chat: ChatSummary) => (chat.background?.agents ?? 0) > 0
const planOf = (chat: ChatSummary) => chat.waiting?.find((one) => one.kind === 'plan')
/** It waits for the person: itself, or a helper of its agent. */
export const needsYou = (chat: ChatSummary) =>
  chat.state === 'waiting' || helpersAsking(chat) > 0 || planOf(chat) !== undefined

export function watchNews(deps: {
  /** The chat as the list has it now. */
  chat: (id: string) => ChatSummary | undefined
  /** The person looks at it right now. */
  watched: (id: string) => boolean
  tell: (news: News) => void
  /** What was told of this chat is over. */
  over: (chat: string) => void
}): NewsWatch {
  /** News on its way, by its chat: the newest counts. */
  const coming = new Map<string, { kind: NewsKind; timer: ReturnType<typeof setTimeout> }>()
  /** What was told last of each chat, until it is over. */
  const told = new Map<string, NewsKind | 'ping'>()
  /** When each chat's agent called its person last, until the chat was seen. */
  const pings = new Map<string, number>()
  /** Ends that were not told because of a ping, and whether they were late. */
  const kept = new Map<string, boolean>()
  /** The asks each chat had: one that comes back after a reconnect is no new one. */
  const asked = new Map<string, Set<string>>()
  /** Chats whose turn ended while helpers went on. "Finished" is owed once those are done, with
      the end of the turn the agent then begins or, when it begins none, of the timer from there. */
  const owed = new Map<string, ReturnType<typeof setTimeout> | undefined>()
  /** Chats the person stopped, and when. */
  const stops = new Map<string, number>()

  const drop = (id: string) => {
    clearTimeout(coming.get(id)?.timer)
    coming.delete(id)
  }

  const endPing = (id: string) => {
    pings.delete(id)
    kept.delete(id)
  }

  function come(id: string, kind: NewsKind, late = false) {
    // It ended before their eyes, whatever they turn to next.
    if (deps.watched(id)) return
    drop(id)
    coming.set(id, { kind, timer: setTimeout(() => say(id, kind, late), SETTLE_MS[kind]) })
  }

  function say(id: string, kind: NewsKind, late: boolean) {
    coming.delete(id)
    const chat = deps.chat(id)
    const still = chat && holds(chat, kind, late)
    if (!chat || !still || deps.watched(id)) return
    if (still === 'done' && Date.now() - (pings.get(id) ?? -Infinity) < PING_HOLDS_MS)
      return void kept.set(id, late)
    told.set(id, still)
    deps.tell({ chat, kind: still })
  }

  /** What it is by now; nothing when it is no news. */
  function holds(chat: ChatSummary, kind: NewsKind, late: boolean): NewsKind | undefined {
    if (kind === 'needs') return needsYou(chat) ? 'needs' : undefined
    if (kind === 'failed') return chat.state === 'failed' ? 'failed' : undefined
    if (chat.state !== 'idle' || helping(chat)) return undefined
    if (planOf(chat)) return 'needs'
    // Cut by a restart, and about to go on by itself: its end is still to come.
    if (chat.goesOnSoon) return undefined
    if (chat.lost) return 'done'
    // Stopped by a person, here or elsewhere, or cut as the app closed: whoever did it knows.
    const stopped = Date.now() - (stops.get(chat.id) ?? -Infinity) < STOP_MS
    if (stopped || chat.ended?.cut || chat.stopped) return undefined
    // A turn the agent began by itself that changed nothing is no news, unless the end of the one
    // before it was not told yet.
    return chat.ended?.minor && !late ? undefined : 'done'
  }

  /** Whether it asks something it did not ask before. */
  function asks(chat: ChatSummary, old: ChatSummary | undefined, known: boolean): boolean {
    const had = asked.get(chat.id)
    if (!chat.waiting) {
      // A host that doesn't say what is asked: the state alone does.
      return known && chat.state === 'waiting' && old?.state !== 'waiting'
    }
    const all = had ?? new Set<string>()
    if (!had) asked.set(chat.id, all)
    let fresh = false
    for (const one of chat.waiting) {
      if (all.has(one.id)) continue
      all.add(one.id)
      // A plan is told with the end of its turn.
      if (one.kind !== 'plan') fresh = true
    }
    if (!known || !fresh) return false
    // It waited already, and what for was read only now (the window started, the line came back).
    const readLate = old?.state === 'waiting' && !old.waiting && chat.state === 'waiting'
    return !readLate
  }

  function one(chat: ChatSummary, old: ChatSummary | undefined, known: boolean) {
    const { id } = chat
    const asksNow = asks(chat, old, known)
    if (chat.state === 'running') {
      if (old && old.state !== 'running' && old.state !== 'waiting') stops.delete(id)
      if (coming.get(id)?.kind !== 'needs') drop(id)
    }
    const kind = told.get(id)
    if (kind) {
      const goesOn =
        kind === 'needs' ? !needsYou(chat) : kind !== 'ping' && chat.state === 'running'
      if (goesOn || (old?.unread && !chat.unread)) {
        told.delete(id)
        endPing(id)
        deps.over(id)
      }
    }
    if (!known) return

    const late = owed.has(id)
    if (late && (chat.state !== 'idle' || helping(chat))) {
      clearTimeout(owed.get(id))
      owed.set(id, undefined)
    }
    if (!old && Date.now() - chat.updated > NEW_MS) return
    if (asksNow && needsYou(chat)) return come(id, 'needs')
    if (!old) {
      if (chat.state === 'failed') come(id, 'failed')
      return
    }
    const worked = old.state === 'running' || old.state === 'waiting'
    if (worked && chat.state === 'failed') {
      owed.delete(id)
      return come(id, 'failed')
    }
    // From "waiting" only with its end at hand: the list alone may just have been read anew.
    if (chat.state === 'idle' && (old.state === 'running' || (worked && chat.ended))) {
      if (helping(chat)) return void owed.set(id, undefined)
      owed.delete(id)
      return come(id, 'done', late)
    }
    if (late && chat.state === 'idle' && !owed.get(id) && !helping(chat))
      owed.set(
        id,
        setTimeout(() => {
          owed.delete(id)
          say(id, 'done', true)
        }, HELPERS_SETTLE_MS),
      )
  }

  return {
    heard(was, now, known) {
      const held = new Map(was.map((chat) => [chat.id, chat]))
      for (const chat of now) {
        // The editor's agent is watched where it was asked.
        if (chat.kind !== 'inline') one(chat, held.get(chat.id), known)
        held.delete(chat.id)
      }
      for (const id of held.keys()) {
        drop(id)
        clearTimeout(owed.get(id))
        owed.delete(id)
        asked.delete(id)
        stops.delete(id)
        endPing(id)
        if (told.delete(id)) deps.over(id)
      }
    },
    seen(id, opened = false) {
      drop(id)
      endPing(id)
      // Opened, also one told before the app was started again goes from the system's list.
      if (told.delete(id) || opened) deps.over(id)
    },
    stopped: (id) => void stops.set(id, Date.now()),
    pinged(id) {
      // An end on its way finds the ping and stays back (`say`).
      pings.set(id, Date.now())
      told.set(id, 'ping')
    },
    unpinged(id) {
      if (told.get(id) === 'ping') told.delete(id)
      const late = kept.get(id)
      endPing(id)
      if (late !== undefined) say(id, 'done', late)
    },
  }
}
