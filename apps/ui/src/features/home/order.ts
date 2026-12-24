/**
 * Which chats New chat shows, and in what order: a chat that needs an answer first, wherever it is;
 * then what failed, what has news, what runs, and the latest. With a folder chosen in the chat box
 * its chats all come before those of other folders, in the same order among themselves: the folder
 * is what you said you are here for. How large a title is comes from its state (Bands.tsx).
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
  /** The request's own id, if `line` is all there is to it: then it may be answered right here. */
  request?: string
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

/** Whether a chat stands back, dimmed: another folder is chosen in the chat box, and it wants
    nothing. */
export const isAway = (chat: HomeChat, folder: string | null, now: number) =>
  folder !== null && chat.project !== folder && reasonOf(chat, now) === 'latest'

/** Whether a chat only is there, from another day. */
export const isOld = (chat: HomeChat, now: number) =>
  now - chat.updated >= DAY && reasonOf(chat, now) === 'latest'

export function homeOrder(
  chats: readonly HomeChat[],
  { folder, now, most }: { folder: string | null; now: number; most: number },
): HomeChat[] {
  return chats
    .filter((chat) => !chat.archived)
    .map((chat) => {
      const rank = RANK[reasonOf(chat, now)]
      const elsewhere = folder !== null && chat.project !== folder
      return { chat, rank, elsewhere: Number(rank > RANK.waiting && elsewhere) }
    })
    .sort(
      (a, b) =>
        Number(a.rank > RANK.waiting) - Number(b.rank > RANK.waiting) ||
        a.elsewhere - b.elsewhere ||
        a.rank - b.rank ||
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
