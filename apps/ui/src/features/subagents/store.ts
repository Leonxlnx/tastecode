/**
 * A chat's helpers as the window knows them: the list the engine keeps current while the
 * Helpers tool watches it (`chat.helpers`), and a helper's conversation, which the engine
 * sends as an ordinary chat under an id named here (`talkId`), so the chat store holds it
 * and the chat's own parts draw it.
 *
 * Without the engine (a plain browser on the interface's own examples) there are none.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ChatHelper } from '@yolren/contracts'
import { host } from '../../host'

// Holds what the engine said: swapped in place by a hot update it would start over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const lists = new Map<string, readonly ChatHelper[]>()
const listeners = new Set<() => void>()
const NONE: readonly ChatHelper[] = []

if (host.engine)
  host.on((message) => {
    if (message.type !== 'chat.helpers') return
    lists.set(message.chat, message.helpers)
    for (const listener of listeners) listener()
  })

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * A chat's helpers, running ones first, newest first in each; kept current while `watch`.
 * `null` until the engine has said, so nothing flashes empty first.
 */
export function useHelpers(chat: string | null, watch: boolean): readonly ChatHelper[] | null {
  useEffect(() => {
    if (!chat || !watch || !host.engine) return
    host.send({ type: 'chat.helpers', chat, watch: true })
    return () => host.send({ type: 'chat.helpers', chat, watch: false })
  }, [chat, watch])
  return useSyncExternalStore(subscribe, () =>
    !host.engine || !chat ? NONE : (lists.get(chat) ?? null),
  )
}

/** The id a helper's conversation is shown under: a chat of the window's that no list has. */
export const talkId = (chat: string, item: string) => `helper:${chat}:${item}`

/**
 * Keeps a helper's conversation coming while `open`, and asks for it again when what can be
 * read of it changes (a helper TasteCode started gets its chat once it starts). Its items
 * are `useChat(talkId(chat, item))`; `chat.answer` and `chat.stop` for that id reach it.
 */
export function useHelperTalk(
  chat: string,
  item: string,
  open: boolean,
  transcript: ChatHelper['transcript'],
): string {
  const as = talkId(chat, item)
  useEffect(() => {
    if (!open || !transcript || !host.engine) return
    host.send({ type: 'chat.helper', chat, item, as, open: true })
    return () => host.send({ type: 'chat.helper', chat, item, as, open: false })
  }, [chat, item, as, open, transcript])
  return as
}
