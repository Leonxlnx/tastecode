/**
 * Which chats New chat shows, and in what order. One rule, whatever is chosen in the chat box: what
 * waits for you first (a chat that needs an answer, one that failed, one with news, one that runs),
 * then the latest. The order is also the size, so an old chat never stands larger than one that
 * wants you. With a folder chosen in the chat box, its chats are the first among the latest ones.
 */
import type { Chat } from '../../chats'

/** What a chat is here for, the loudest first. */
export type Reason = 'waiting' | 'failed' | 'news' | 'running' | 'latest'

export interface HomeChat extends Chat {
  /** Its last turn ended without you: also of a chat that failed, which has no "New" of its own. */
  unread?: boolean
  /** The folder's name; none for a chat without one. */
  folder?: string
  /** The one line under its title: what it asks, or what the agent said last. */
  line?: string
  /** What kind of thing it waits for, when it waits. */
  ask?: 'approval' | 'question' | 'plan'
}

const DAY = 86_400_000
/** A failure you have seen stops coming first after this long: it is an old chat by then. */
export const FAILED_FOR = 2 * DAY

const RANK: Record<Reason, number> = { waiting: 0, failed: 1, news: 2, running: 3, latest: 4 }

export function reasonOf(chat: HomeChat, now: number): Reason {
  if (chat.status === 'waiting') return 'waiting'
  if (chat.status === 'failed')
    return chat.unread || now - chat.updated < FAILED_FOR ? 'failed' : 'latest'
  if (chat.status === 'ready') return 'news'
  return chat.status === 'running' ? 'running' : 'latest'
}

/** Whether a chat wants you: these say what they have to say at once, also on a small band. */
export const wantsYou = (reason: Reason) =>
  reason === 'waiting' || reason === 'failed' || reason === 'news'

/** Whether a chat stands back: another folder is chosen in the chat box, and it wants nothing. */
export const isAway = (chat: HomeChat, folder: string | null, now: number) =>
  folder !== null && chat.project !== folder && reasonOf(chat, now) === 'latest'

export function homeOrder(
  chats: readonly HomeChat[],
  { folder, now, most }: { folder: string | null; now: number; most: number },
): HomeChat[] {
  return chats
    .filter((chat) => !chat.archived)
    .map((chat) => ({
      chat,
      rank: RANK[reasonOf(chat, now)],
      away: Number(isAway(chat, folder, now)),
    }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.away - b.away ||
        b.chat.updated - a.chat.updated ||
        a.chat.id.localeCompare(b.chat.id),
    )
    .slice(0, Math.max(0, most))
    .map((one) => one.chat)
}

/**
 * The order the page keeps while the pointer or the focus is on it: the chats it shows stay where
 * they are until you have moved on, unless one of them is gone.
 */
export function heldOrder(
  shown: readonly string[],
  next: readonly HomeChat[],
  all: readonly HomeChat[],
): HomeChat[] | null {
  if (shown.length !== next.length || shown.length === 0) return null
  const byId = new Map(all.map((chat) => [chat.id, chat]))
  const same = shown.map((id) => byId.get(id))
  return same.every((chat) => chat !== undefined && !chat.archived) ? (same as HomeChat[]) : null
}
