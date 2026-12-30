/**
 * Keeps a list's order for a moment while someone is at it: a chat that ends its turn would
 * otherwise go to the top just as another one is being pressed, and the press would open the
 * wrong chat. What the rows say goes on changing; only their places wait, until the pointer
 * left the list or has rested for a while (it often stays there while one types elsewhere).
 *
 * Outside React, as the store the lists read is: the order kept and the change that would have
 * moved it are then drawn together.
 */
import { useSyncExternalStore } from 'react'

/** The pointer has to rest this long before the rows may move under it. */
export const STILL_MS = 4000

export type Still<T> = {
  /** The pointer or a key is at the list. */
  stir: () => void
  /** The pointer left it. */
  leave: () => void
  /** For as long as a menu is open or a row is dragged. */
  keep: (on: boolean) => void
  /** Called before a change: keeps what `make` says, if someone is at the list. */
  hold: (make: () => T) => void
  /** Hears that the rows are about to move after all. */
  beforeMove: (listener: () => void) => () => void
  /** What is kept, or null. */
  useHeld: () => T | null
}

export function createStill<T>(ms = STILL_MS): Still<T> {
  let held: T | null = null
  let at = -Infinity
  let kept = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  const movers = new Set<() => void>()
  const tell = () => {
    for (const one of listeners) one()
  }
  const left = () => ms - (performance.now() - at)
  const look = () => {
    clearTimeout(timer)
    if (held === null || kept) return
    if (left() > 0) {
      timer = setTimeout(look, left())
      return
    }
    for (const one of movers) one()
    held = null
    tell()
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }
  return {
    stir: () => {
      at = performance.now()
    },
    leave: () => {
      at = -Infinity
      look()
    },
    keep: (on) => {
      kept = on
      look()
    },
    hold: (make) => {
      if (held !== null || (!kept && left() <= 0)) return
      held = make()
      tell()
      look()
    },
    beforeMove: (listener) => {
      movers.add(listener)
      return () => void movers.delete(listener)
    },
    useHeld: () => useSyncExternalStore(subscribe, () => held),
  }
}
