import { savePreference } from '../engine/preferences'
/**
 * Whether the chat shows what an agent thought (its "Thought for 12s" rows): one choice for
 * every chat, on this computer (Settings, General). On unless turned off.
 */
import { useSyncExternalStore } from 'react'

const KEY = 'yolren.chat.thinking'
const heard = new Set<() => void>()
const read = () => {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}
let shown = read()

const tell = (on: boolean) => {
  if (on === shown) return
  shown = on
  for (const listener of heard) listener()
}

export const useThoughtsShown = () =>
  useSyncExternalStore(
    (listener) => {
      heard.add(listener)
      return () => void heard.delete(listener)
    },
    () => shown,
  )

export function setThoughtsShown(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // Full or refused: it lasts until the window closes.
  }
  savePreference({ thinking: on })
  tell(on)
}

// Another window of the app changed it.
addEventListener('storage', (e) => {
  if (e.key === KEY) tell(e.newValue !== 'off')
})
