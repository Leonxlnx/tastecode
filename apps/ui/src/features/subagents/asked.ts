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
export type Asks = { said: readonly Said[]; of: ReadonlyMap<string, Said> }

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
  return { said, of }
}

/** The helpers of one of your messages that have ended, the newest end first. */
export type AskGroup = {
  /** The message; '' for those of messages that aren't loaded. */
  id: string
  /** When it was sent, else when its first helper started. */
  at: number
  /** Its first words; none where it isn't loaded. */
  text: string
  helpers: ChatHelper[]
  failed: number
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

/** Helpers that ended, by the message they were started for: the newest message first. */
export function groupsOf(ended: readonly ChatHelper[], { said, of }: Asks): AskGroup[] {
  const groups = new Map<string, AskGroup>()
  for (const helper of ended) {
    // One on a page of the chat that isn't loaded has no row here: the message before it by time.
    const ask = of.get(helper.item) ?? said.findLast((one) => one.at <= helper.at)
    const id = ask?.id ?? ''
    let group = groups.get(id)
    if (!group) {
      group = {
        id,
        at: ask?.at ?? helper.at,
        text: ask ? firstLine(ask) : '',
        helpers: [],
        failed: 0,
      }
      groups.set(id, group)
    }
    if (!ask) group.at = Math.min(group.at, helper.at)
    group.helpers.push(helper)
    if (helper.state === 'failed') group.failed++
  }
  for (const group of groups.values()) group.helpers.sort((a, b) => endOf(b) - endOf(a))
  return [...groups.values()].sort((a, b) => b.at - a.at)
}

/** Reads a chat again only once it has more or fewer rows: streamed words change none of this.
    The helpers are an argument so that a change of them reads it again too. A list that isn't up
    keeps what it read. */
function byRows(chat: string | null, _helpers: unknown, active: boolean) {
  let kept = chatData(chat)
  return () => {
    if (!active) return kept
    const now = chatData(chat)
    if (now.items.length !== kept.items.length || now.items[0] !== kept.items[0]) kept = now
    return kept
  }
}

/** A chat's `Asks`, for its helpers as they are now. */
export function useAsks(
  chat: string | null,
  helpers: readonly ChatHelper[] | null,
  active: boolean,
): Asks {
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
