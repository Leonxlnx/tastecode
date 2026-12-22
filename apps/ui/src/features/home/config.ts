/**
 * Which New chat page is shown (Settings › Appearance): the chats around the chat box, or Quiet, a
 * short plain list over the wallpaper. Kept in localStorage like the interface's other settings.
 */
import { useSyncExternalStore } from 'react'

export type HomeLook = 'bands' | 'quiet'

export const HOME_LOOKS: readonly { id: HomeLook; label: string }[] = [
  { id: 'bands', label: 'Your chats' },
  { id: 'quiet', label: 'Quiet' },
]

const KEY = 'yolren.home'
const COUNT_KEY = 'yolren.home.count'

const read = (): HomeLook => {
  try {
    return localStorage.getItem(KEY) === 'quiet' ? 'quiet' : 'bands'
  } catch {
    return 'bands'
  }
}

let look = read()
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

export function setHomeLook(next: HomeLook) {
  if (next === look) return
  look = next
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // Not kept: it holds for this window.
  }
  tell()
}

const subscribe = (listener: () => void) => {
  // The first listener also hears a change made in another window.
  if (!listeners.size) addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) removeEventListener('storage', onStorage)
  }
}

function onStorage(e: StorageEvent) {
  if (e.key !== null && e.key !== KEY) return
  const next = read()
  if (next === look) return
  look = next
  tell()
}

export const homeLook = (): HomeLook => look
export const useHomeLook = () => useSyncExternalStore(subscribe, homeLook)

/** How many chats the page showed last: what it draws until the server has said which. */
export function rememberedCount(): number | null {
  try {
    const kept = Number(localStorage.getItem(COUNT_KEY) ?? NaN)
    return Number.isInteger(kept) && kept >= 0 && kept <= 9 ? kept : null
  } catch {
    return null
  }
}

export function rememberCount(count: number) {
  if (rememberedCount() === count) return
  try {
    localStorage.setItem(COUNT_KEY, String(count))
  } catch {
    // Not kept: the next start draws its first guess.
  }
}
