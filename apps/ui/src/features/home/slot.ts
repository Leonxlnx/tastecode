/**
 * The colour of its band goes on with a chat: its head, its tab and its sign at work have it
 * (styles/features/strip.css). It is that of the band the chat was opened from; every other chat, and
 * every page that is none, has one of the five by its name, the same each time.
 */
import { useSyncExternalStore } from 'react'

const BANDS = 5
const kept = new Map<string, number>()
const heard = new Set<() => void>()

/** The chat was opened from the band at `index`, counted from the chat box. */
export function keepBand(chat: string, index: number): void {
  kept.set(chat, (index % BANDS) + 1)
  for (const tell of heard) tell()
}

/** Which band's colour is a chat's or a page's: 1 to 5, as in `--home-1`. */
export function bandOf(name: string): number {
  const own = kept.get(name)
  if (own !== undefined) return own
  let sum = 0
  for (let i = 0; i < name.length; i++) sum = (sum * 31 + name.charCodeAt(i)) >>> 0
  return (sum % BANDS) + 1
}

const listen = (tell: () => void) => {
  heard.add(tell)
  return () => void heard.delete(tell)
}

export const useBand = (name: string): number => useSyncExternalStore(listen, () => bandOf(name))
