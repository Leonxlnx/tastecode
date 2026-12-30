/**
 * The side chat that is up in the panel beside each chat, and what is typed in its box: after a
 * restart, or a crash, it is there as it was, not a greeting and an empty box. Written as it
 * changes, for as long as its tab in the panel is open.
 */
import { perChat } from '../drafts/per-chat'

type Up = { thread: string | null; draft: string; at: number }

const { read, write } = perChat<Up>(
  'yolren.sidechat.up',
  (raw) => {
    const { thread, draft, at } = (raw ?? {}) as Partial<Record<keyof Up, unknown>>
    if (typeof draft !== 'string' || typeof at !== 'number') return null
    return { thread: typeof thread === 'string' ? thread : null, draft, at }
  },
  20,
)

/** Beside a tab without a chat (New chat, a page). */
const keyOf = (beside: string | null) => beside ?? ''

export const sideUp = (beside: string | null): Up | undefined => read()[keyOf(beside)]

export function keepSideUp(beside: string | null, thread: string | null, draft: string) {
  const kept = read()
  if (thread || draft) kept[keyOf(beside)] = { thread, draft, at: Date.now() }
  else if (kept[keyOf(beside)]) delete kept[keyOf(beside)]
  else return
  write(kept)
}
