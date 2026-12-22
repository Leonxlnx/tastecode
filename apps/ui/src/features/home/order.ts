/**
 * Which chats New chat shows, and in what order: what waits for you first (a chat that needs an
 * answer, one that failed, one with news, one that runs), then the latest. With a folder chosen in
 * the chat box, that folder's chats come before the others, in the same order among themselves.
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

/** Whether a chat wants you: these are lit, and say what the agent said last. */
export const wantsYou = (reason: Reason) =>
  reason === 'waiting' || reason === 'failed' || reason === 'news'

export function homeOrder(
  chats: readonly HomeChat[],
  { folder, now, most }: { folder: string | null; now: number; most: number },
): HomeChat[] {
  if (most <= 0) return []
  const placed = chats
    .filter((chat) => !chat.archived)
    .map((chat) => ({
      chat,
      here: folder !== null && chat.project === folder ? 0 : 1,
      rank: RANK[reasonOf(chat, now)],
    }))
    .sort(
      (a, b) =>
        a.here - b.here ||
        a.rank - b.rank ||
        b.chat.updated - a.chat.updated ||
        a.chat.id.localeCompare(b.chat.id),
    )
  const shown = placed.slice(0, most)
  // A chat of another folder that waits for an answer is never left out for a merely recent one.
  const cut = placed.slice(most).find((one) => one.rank === RANK.waiting)
  if (cut && !shown.some((one) => one.here === 1 && one.rank === RANK.waiting)) {
    const last = shown[shown.length - 1]!
    if (last.rank !== RANK.waiting) shown[shown.length - 1] = cut
  }
  return shown.map((one) => one.chat)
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
