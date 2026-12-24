/**
 * Which New chat page is shown (Settings › Appearance): the chats around the chat box, or Quiet, a
 * short list over it. Its colours are the theme's. Kept in localStorage like the interface's other
 * settings.
 */
import { useSyncExternalStore } from 'react'

export type HomeLook = 'bands' | 'quiet'

export const HOME_LOOKS: readonly { id: HomeLook; label: string }[] = [
  { id: 'bands', label: 'Colour bands' },
  { id: 'quiet', label: 'Quiet' },
]

const KEY = 'yolren.home'
const COUNT_KEY = 'yolren.home.count'

const kept = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Not kept: it holds for this window.
  }
}

const readLook = (): HomeLook => (kept(KEY) === 'quiet' ? 'quiet' : 'bands')

let look = readLook()

const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

export function setHomeLook(next: HomeLook) {
  if (next === look) return
  look = next
  keep(KEY, next)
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
  look = readLook()
  tell()
}

export const homeLook = (): HomeLook => look
export const useHomeLook = () => useSyncExternalStore(subscribe, homeLook)

/** How many chats the page showed last: what it draws until the server has said which. */
export function rememberedCount(): number | null {
  const count = Number(kept(COUNT_KEY) ?? NaN)
  return Number.isInteger(count) && count >= 0 && count <= 9 ? count : null
}

export function rememberCount(count: number) {
  if (rememberedCount() !== count) keep(COUNT_KEY, String(count))
}
