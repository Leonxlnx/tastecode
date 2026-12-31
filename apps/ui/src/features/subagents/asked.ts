/**
 * Which of your messages a chat's helpers were started for, so the list of those that ended can
 * stand under them: what the person remembers is what they asked, not when an agent ended.
 */
import { useMemo } from 'react'
import type { ChatHelper, ChatItem } from '@yolren/contracts'
import { chatData, useChat, wordsOf } from '../../chat/store'
import { clockWords, dateWords, daysSince } from '../../when'

type Said = Extract<ChatItem, { kind: 'user' }>

/** Your messages in a chat, in their order, and under which one each helper's row stands. */
export type Asks = {
  said: readonly Said[]
  of: ReadonlyMap<string, Said>
  /** The first words of one of them. */
  textOf: (id: string) => string
}

export function asksOf(items: readonly ChatItem[]): Asks {
  const said: Said[] = []
  const of = new Map<string, Said>()
  for (const item of items) {
    // One that waits has started nothing yet.
    if (item.kind === 'user' && !item.queued) said.push(item)
    else if (item.kind === 'tool' && item.helper) {
      const last = said.at(-1)
      // Not the row's id: that can be the script's that started it, or its question's.
      if (last) of.set(item.helper.item, last)
    }
  }
  const textOf = (id: string) => {
    const one = said.find((each) => each.id === id)
    return one ? firstLine(one) : ''
  }
  return { said, of, textOf }
}

export const endOf = (helper: ChatHelper) => helper.ended ?? helper.at + (helper.ms ?? 0)
/** Else `endOf` is only when it began: nobody said how long one worked that its app's end cut off. */
export const endKnown = (helper: ChatHelper) =>
  helper.ended !== undefined || helper.ms !== undefined

/** As much of a message as a row or its hint can show: a pasted log is one line of thousands. */
const LONGEST = 240

/** The first line of a message with words in it. */
const firstLine = (item: Said) =>
  /\S[^\r\n]*/.exec(wordsOf(item))?.[0].slice(0, LONGEST) ?? 'Message'

/** Reads a chat again only once it has more or fewer rows: streamed words change none of this.
    `_with` is an argument so that a change of it reads it again too. A list that isn't up keeps
    what it read. */
function byRows(chat: string | null, _with: unknown, active: boolean) {
  let kept = chatData(chat)
  return () => {
    if (!active) return kept
    const now = chatData(chat)
    if (now.items.length !== kept.items.length || now.items[0] !== kept.items[0]) kept = now
    return kept
  }
}

/** A chat's `Asks`. `helpers`: how many there are now. */
export function useAsks(chat: string | null, helpers: number, active: boolean): Asks {
  const read = useMemo(() => byRows(chat, helpers, active), [chat, helpers, active])
  const { items } = useChat(chat, read, false)
  return useMemo(() => asksOf(items), [items])
}

/** When a message was sent, as short as it can be: its time today, else its day. */
export function whenAsked(at: number, now: number): string {
  const days = daysSince(at, now)
  if (days <= 0) return clockWords(at)
  return days === 1 ? 'Yesterday' : dateWords(at, now)
}
