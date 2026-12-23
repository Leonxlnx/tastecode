/**
 * Which New chat page is shown (Settings › Appearance): the chats around the chat box, or Quiet, a
 * short list over it; and in which colours. Kept in localStorage like the interface's other
 * settings.
 */
import { useSyncExternalStore } from 'react'

export type HomeLook = 'bands' | 'quiet'

export const HOME_LOOKS: readonly { id: HomeLook; label: string }[] = [
  { id: 'bands', label: 'Colour bands' },
  { id: 'quiet', label: 'Quiet' },
]

/** The page's colours: a set of six for each, dark and light (styles/features/home.css). */
export type HomePalette = 'logo' | 'ocean' | 'forest' | 'sunset' | 'amber' | 'rose' | 'lavender'

export const HOME_PALETTES: readonly { id: HomePalette; label: string }[] = [
  { id: 'logo', label: 'Default' },
  { id: 'ocean', label: 'Ocean' },
  { id: 'forest', label: 'Forest' },
  { id: 'sunset', label: 'Sunset' },
  { id: 'amber', label: 'Amber' },
  { id: 'rose', label: 'Rose' },
  { id: 'lavender', label: 'Lavender' },
]

const KEY = 'yolren.home'
const PALETTE_KEY = 'yolren.home.palette'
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
const readPalette = (): HomePalette => {
  const id = kept(PALETTE_KEY)
  return HOME_PALETTES.find((one) => one.id === id)?.id ?? 'logo'
}

let look = readLook()
let palette = readPalette()
/** The colours are the root's custom properties, so whoever draws with them reads them there. */
const wear = () => void (document.documentElement.dataset['home'] = palette)
if (typeof document !== 'undefined') wear()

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

export function setHomePalette(next: HomePalette) {
  if (next === palette) return
  palette = next
  wear()
  keep(PALETTE_KEY, next)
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
  if (e.key !== null && e.key !== KEY && e.key !== PALETTE_KEY) return
  look = readLook()
  palette = readPalette()
  wear()
  tell()
}

export const homeLook = (): HomeLook => look
export const useHomeLook = () => useSyncExternalStore(subscribe, homeLook)
export const homePalette = (): HomePalette => palette
export const useHomePalette = () => useSyncExternalStore(subscribe, homePalette)

/** How many chats the page showed last: what it draws until the server has said which. */
export function rememberedCount(): number | null {
  const count = Number(kept(COUNT_KEY) ?? NaN)
  return Number.isInteger(count) && count >= 0 && count <= 9 ? count : null
}

export function rememberCount(count: number) {
  if (rememberedCount() !== count) keep(COUNT_KEY, String(count))
}
