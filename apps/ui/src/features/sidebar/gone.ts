import { useSyncExternalStore } from 'react'

/**
 * The project folders the server lists as gone (moved or deleted), for the panels and the chat
 * box. Kept apart from the sidebar's store (which the server's list fills, store.ts) so a panel
 * can read it without starting that store.
 */
let gone: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

/** Told the server's projects each time the list changes; a set that stays the same is kept. */
export function setGoneFolders(places: readonly { path: string; gone?: boolean }[] | null): void {
  const next = new Set((places ?? []).filter((place) => place.gone === true).map((one) => one.path))
  if (next.size === gone.size && [...next].every((path) => gone.has(path))) return
  gone = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The gone folders now: the same set until one goes or comes back. */
export const goneFolders = (): ReadonlySet<string> => gone

export const useGoneFolders = (): ReadonlySet<string> =>
  useSyncExternalStore(subscribe, goneFolders)
