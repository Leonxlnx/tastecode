/**
 * A chat's helpers as the window knows them: the list the engine keeps current while the
 * Tasks tool watches it (`chat.helpers`), and a helper's conversation, which the engine
 * sends as an ordinary chat under an id of its own (`talkId`), so the chat store holds it
 * and the chat's own parts draw it.
 *
 * Without the engine (a plain browser on the interface's own examples) there are none.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ChatHelper } from '@yolren/contracts'
import { host } from '../../host'
import { talkId } from './talk'

// Holds what the engine said: swapped in place by a hot update it would start over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

let lists: ReadonlyMap<string, readonly ChatHelper[]> = new Map()
const listeners = new Set<() => void>()
const NONE: readonly ChatHelper[] = []

if (host.engine)
  host.on((message) => {
    if (message.type !== 'chat.helpers') return
    lists = new Map(lists).set(message.chat, message.helpers)
    for (const listener of listeners) listener()
  })

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** How many views of this window follow a list or a conversation. The engine keeps one of each: a
    view that goes must not end it for another that still shows it (the Tasks tool beside the
    page of what needs you). */
const followed = new Map<string, number>()

/** Follows one: asked for each time, which tells it again, and let go with its last view. */
function follow(key: string, ask: (on: boolean) => void) {
  followed.set(key, (followed.get(key) ?? 0) + 1)
  ask(true)
  return () => {
    const left = followed.get(key)! - 1
    if (left > 0) return void followed.set(key, left)
    followed.delete(key)
    ask(false)
  }
}

/**
 * A chat's helpers, running ones first, newest first in each; kept current while `watch`.
 * `null` until the engine has said, so nothing flashes empty first.
 */
export function useHelpers(chat: string | null, watch: boolean): readonly ChatHelper[] | null {
  useEffect(() => {
    if (!chat || !watch || !host.engine) return
    return follow(chat, (watch) => host.send({ type: 'chat.helpers', chat, watch }))
  }, [chat, watch])
  return useSyncExternalStore(subscribe, () =>
    !host.engine || !chat ? NONE : (lists.get(chat) ?? null),
  )
}

/** The helpers of several chats, by chat: those the engine has told of. */
export function useHelpersOf(
  chats: readonly string[],
  watch: boolean,
): ReadonlyMap<string, readonly ChatHelper[]> {
  // The chats come newest first: one that moves up must not end and begin again to follow them all.
  const key = chats.toSorted().join('\n')
  useEffect(() => {
    if (!key || !watch || !host.engine) return
    const ends = key
      .split('\n')
      .map((chat) => follow(chat, (watch) => host.send({ type: 'chat.helpers', chat, watch })))
    return () => {
      for (const end of ends) end()
    }
  }, [key, watch])
  const all = useSyncExternalStore(subscribe, () => lists)
  return new Map(key.split('\n').flatMap((chat) => (all.has(chat) ? [[chat, all.get(chat)!]] : [])))
}

/**
 * Keeps a helper's conversation coming while `open`, and asks for it again when what can be
 * read of it changes (a helper TasteCode started gets its chat once it starts). Its items
 * are `useChat(talkId(chat, item))`; `chat.answer` and `chat.stop` for that id reach it.
 * `asking` (`ChatHelper.asking`): the conversation of the helper below it that asks instead.
 * `agent` (`ChatWorkflowAgent.transcript`): that of one agent of a workflow.
 */
export function useHelperTalk(
  chat: string,
  item: string,
  open: boolean,
  transcript: ChatHelper['transcript'],
  asking?: string,
  agent?: string,
): string {
  const as = talkId(chat, item, asking ?? agent)
  useEffect(() => {
    if (!open || !transcript || !host.engine) return
    const which = { ...(asking ? { asks: true as const } : {}), ...(agent ? { agent } : {}) }
    return follow(as, (open) => host.send({ type: 'chat.helper', chat, item, as, open, ...which }))
  }, [chat, item, as, open, transcript, asking, agent])
  return as
}

/** Stops these helpers of a chat and nothing else: its agent goes on. */
export function stopHelpers(chat: string, helpers: readonly ChatHelper[]) {
  const items = helpers.filter((helper) => helper.stops && !helper.stopping).map((one) => one.item)
  if (items.length > 0) host.send({ type: 'chat.helperStop', chat, items })
}
