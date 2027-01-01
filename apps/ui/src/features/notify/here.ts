/**
 * The notes inside the window (InWindow.tsx): what happened in another chat while the window is in
 * front of you, where a notification of the system's would tell you what you are nearly looking
 * at. A few at most, the newest on top, one for each chat; one that needs you stays longer. They
 * make no sound: you are here.
 */
import { useSyncExternalStore } from 'react'
import type { NewsKind } from './choices'

/** News of a chat, or what its agent calls you back for (ping.ts). */
export type HereKind = NewsKind | 'ping'

export type HereNote = {
  /** The chat's id, or the place it leads to (places.ts). */
  tag: string
  /** A newer one with the same tag is another note. */
  n: number
  kind: HereKind
  title: string
  body: string
  /** The one thing to do about it: a press on the rest of it leads nowhere then. */
  action?: { label: string; act: () => void }
}

export const MOST_HERE = 3
/** How long one stays, unless the pointer or the focus is on it. */
export const HERE_MS: Readonly<Record<HereKind, number>> = {
  done: 6_000,
  ping: 12_000,
  needs: 12_000,
  failed: 12_000,
}

let notes: readonly HereNote[] = []
let count = 0
const listeners = new Set<() => void>()
function set(next: readonly HereNote[]) {
  notes = next
  for (const listener of listeners) listener()
}

export function showHere(note: Omit<HereNote, 'n'>) {
  const rest = notes.filter((one) => one.tag !== note.tag)
  // One that needs you outlives those that don't.
  while (rest.length >= MOST_HERE) {
    const drop = rest.findLastIndex((one) => one.kind === 'done')
    rest.splice(drop < 0 ? rest.length - 1 : drop, 1)
  }
  set([{ ...note, n: ++count }, ...rest])
}

export function dropHere(tag: string, n?: number) {
  const next = notes.filter((one) => one.tag !== tag || (n !== undefined && one.n !== n))
  if (next.length !== notes.length) set(next)
}

export const notesHere = () => notes
export const useNotesHere = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, notesHere)
