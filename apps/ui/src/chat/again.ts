/**
 * What Try again does under a turn that failed. An agent that never got to work (its session
 * didn't start, its service refused) has not seen your message or did nothing about it: it gets
 * the same message again, with what was attached and with Creatify if it was on. Where the agent
 * can go back, it goes back to before it, so the message isn't there twice. Once it had begun, it
 * is asked in a few words to go on from there: sent whole again, the message would have it start
 * over.
 */
import {
  CREATIFY_MESSAGE_PREFIX,
  type ChatInfo,
  type ChatItem,
  type ChatPart,
} from '@yolren/contracts'
import { FORM_REPLY_PREFIX, PASSED_ON_PREFIX, UNTIL_PROMPT_PREFIX } from '../engine/core/dev'
import { withCreatify } from '../features/composer/creatify'
import { draftOf } from './Queued'
import { withTier } from './setupTier'
import { sendMessage } from './store'

export const TRY_AGAIN = 'Try that again.'

export type Said = Extract<ChatItem, { kind: 'user' }>

/** Your messages of the failed turn that ended with the item `turn`, if the agent said and did
    nothing in it. */
export function unanswered(items: ChatItem[], turn: string): Said[] {
  const end = items.findIndex((item) => item.id === turn)
  const mine: Said[] = []
  for (let at = end - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.kind === 'turn') break
    if (item.kind === 'user') {
      if (!item.queued) mine.unshift(item)
    } else if (item.kind !== 'notice' && item.kind !== 'thinking') return []
  }
  return mine
}

/** Messages of yours as they were sent, for sending them again as one. */
export async function asSent(chat: string, messages: Said[]): Promise<ChatPart[]> {
  const each = await Promise.all(messages.map((item) => draftOf(chat, item)))
  return markedAs(
    messages,
    each.flatMap((one, n) => (n > 0 ? [{ text: '\n\n' }, ...one] : one)),
  )
}

/** Parts that go in the place of messages of yours, marked as those were: with Creatify if it was
    on, and a log you sent on, or that `/until` sent, is no wish of yours the second time either,
    nor are the labels of an agent's form. */
export function markedAs(messages: Said[], parts: ChatPart[]): ChatPart[] {
  const sentAs = (prefix: string) => messages.some((item) => item.id.startsWith(prefix))
  const quoted = sentAs(PASSED_ON_PREFIX) || sentAs(UNTIL_PROMPT_PREFIX)
  const mark = quoted ? 'passedOn' : sentAs(FORM_REPLY_PREFIX) ? 'formReply' : undefined
  const said = mark
    ? parts.map((part) => ('text' in part ? { ...part, [mark]: true as const } : part))
    : parts
  return sentAs(CREATIFY_MESSAGE_PREFIX) ? withCreatify(said) : said
}

/** Chats whose message is being put together: a second press meanwhile sends nothing. */
const underWay = new Set<string>()

export async function tryAgain(chat: string, items: ChatItem[], turn: string, info: ChatInfo) {
  const mine = unanswered(items, turn)
  if (mine.length === 0) return void sendMessage(chat, [{ text: TRY_AGAIN }], withTier(info.setup))
  if (underWay.has(chat)) return
  underWay.add(chat)
  try {
    const parts = await asSent(chat, mine)
    const back = info.can?.edit !== false && mine.length === 1 ? mine[0]!.id : undefined
    sendMessage(chat, parts, withTier(info.setup), undefined, back)
  } finally {
    underWay.delete(chat)
  }
}
