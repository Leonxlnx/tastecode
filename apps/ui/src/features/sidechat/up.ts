/**
 * The side chat that is up in the panel beside each chat, and what is typed in its box: after a
 * restart, or a crash, it is there as it was, not a greeting and an empty box. Written as it
 * changes, for as long as its tab in the panel is open.
 */
import { perChat } from '../drafts/per-chat'

type Up = { thread: string | null; draft: string; at: number }

/** More of a draft than this isn't kept, as in the chat box (drafts/kept.ts): the storage holds the
    window's tabs and every other draft too, and nothing is written once it is full. */
const LONGEST = 500_000

const { read, write } = perChat<Up>(
  'yolren.sidechat.up',
  (raw) => {
    const { thread, draft, at } = (raw ?? {}) as Partial<Record<keyof Up, unknown>>
    if (typeof draft !== 'string' || typeof at !== 'number') return null
    return { thread: typeof thread === 'string' ? thread : null, draft, at }
  },
  20,
)

/**
 * A chat can have several side chats: each is known by its tab in the panel (`place`: the
 * window's tab, whose id is new after a restart, and the panel's). Beside a tab without a chat
 * (New chat, a page) there is only the latter.
 */
export const upKey = (beside: string | null, place = '') =>
  `${beside ?? ''} ${place.slice(place.indexOf(' ') + 1)}`

/** The pane that each is kept for. Two New chats have the same key: the second neither starts with
    what is up in the first, nor writes over it. */
const holders = new Map<string, object>()

export const sideUp = (key: string): Up | undefined => (holders.has(key) ? undefined : read()[key])

export function keepSideUp(key: string, pane: object, thread: string | null, draft: string) {
  if ((holders.get(key) ?? pane) !== pane) return
  holders.set(key, pane)
  const kept = read()
  if (thread || draft) kept[key] = { thread, draft: draft.slice(0, LONGEST), at: Date.now() }
  else if (kept[key]) delete kept[key]
  else return
  write(kept)
}

/** Its tab was closed, or stands beside another chat now. */
export function dropSideUp(key: string, pane: object) {
  if (holders.get(key) !== pane) return
  keepSideUp(key, pane, null, '')
  holders.delete(key)
}
