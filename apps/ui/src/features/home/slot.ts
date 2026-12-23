/**
 * The colour of its band goes on with a chat: its head, its tab, its sign at work and its dot in the
 * sidebar have it (styles/features/strip.css). While New chat shows it, it is that of its band there;
 * a chat that was opened keeps the one it had then; every other chat has one of the five by its name,
 * the same each time. A page that is no chat has none of them, but the theme's accent.
 */
import { useEffect, useSyncExternalStore } from 'react'

const BANDS = 5
const kept = new Map<string, number>()
let shown: ReadonlyMap<string, number> = new Map()
const heard = new Set<() => void>()

/** The chat was opened from the band at `index`, counted from the chat box. */
export function keepBand(chat: string, index: number): void {
  kept.set(chat, (index % BANDS) + 1)
  for (const tell of heard) tell()
}

/** New chat's bands as they stand, the one at the chat box first. */
export function showBands(chats: readonly string[]): void {
  // A band that is no chat (a way to begin) has no name here.
  shown = new Map(
    chats.flatMap((chat, at): [string, number][] => (chat ? [[chat, (at % BANDS) + 1]] : [])),
  )
  for (const tell of heard) tell()
}

/** Which band's colour is a chat's or a page's: 1 to 5, as in `--home-1`. */
export function bandOf(name: string): number {
  const own = kept.get(name) ?? shown.get(name)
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

/** The band of a chat that is open: whatever comes and goes on New chat, it keeps the one it has. */
export function useOwnBand(chat: string): number {
  useEffect(() => {
    if (!kept.has(chat)) kept.set(chat, bandOf(chat))
  }, [chat])
  return useBand(chat)
}
