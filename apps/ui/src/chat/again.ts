/**
 * What Try again does under a turn that failed. An agent that never got to work (its session
 * didn't start, its service refused) has not seen your message or did nothing about it: it gets
 * the same message again, with what was attached. Where the agent can go back, it goes back to
 * before it, so the message isn't there twice. Once it had begun, it is asked in a few words to
 * go on from there: sent whole again, the message would have it start over.
 */
import type { ChatInfo, ChatItem } from '@yolren/contracts'
import { draftOf, editable } from './Queued'
import { sendMessage } from './store'

export const TRY_AGAIN = 'Try that again.'

type Said = Extract<ChatItem, { kind: 'user' }>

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

export async function tryAgain(chat: string, items: ChatItem[], turn: string, info: ChatInfo) {
  const mine = unanswered(items, turn)
  if (mine.length === 0 || !mine.every(editable))
    return void sendMessage(chat, [{ text: TRY_AGAIN }], info.setup)
  const parts = await Promise.all(mine.map((item) => draftOf(chat, item)))
  const back = info.can?.edit !== false && mine.length === 1 ? mine[0]!.id : undefined
  sendMessage(
    chat,
    parts.flatMap((one, n) => (n > 0 ? [{ text: '\n\n' }, ...one] : one)),
    info.setup,
    undefined,
    back,
  )
}
