/**
 * Voice messages (Settings, General): the chat box has a microphone while the model picked can
 * hear, and what you record goes to it as the recording itself. One choice for this computer,
 * on unless turned off. Off, there is no microphone; messages already sent still play.
 */
import { useSyncExternalStore } from 'react'

const KEY = 'yolren.chat.voiceMessages'
const heard = new Set<() => void>()
const read = () => {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}
let on = read()

const tell = (next: boolean) => {
  if (next === on) return
  on = next
  for (const listener of heard) listener()
}

export const useVoiceMessages = () =>
  useSyncExternalStore(
    (listener) => {
      heard.add(listener)
      return () => void heard.delete(listener)
    },
    () => on,
  )

export function setVoiceMessages(next: boolean) {
  try {
    localStorage.setItem(KEY, next ? 'on' : 'off')
  } catch {
    // Full or refused: it lasts until the window closes.
  }
  tell(next)
}

// Another window of the app changed it.
addEventListener('storage', (e) => {
  if (e.key === KEY) tell(e.newValue !== 'off')
})
