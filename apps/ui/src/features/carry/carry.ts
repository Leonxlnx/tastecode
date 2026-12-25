/**
 * An earlier chat the next new one carries on: chosen in a chat's menu (Continue in project…),
 * said over New chat's box (CarryNote.tsx) and given to the server with the first message
 * (`thread.start` with `continueFrom`), which hands the conversation to whatever agent runs the
 * new chat. The earlier chat stays as it is. Kept in memory only: a restart starts fresh.
 */
import { useSyncExternalStore } from 'react'

let carried: string | null = null
const listeners = new Set<() => void>()

function set(chat: string | null) {
  if (carried === chat) return
  carried = chat
  for (const listener of listeners) listener()
}

export const carryOn = (chat: string) => set(chat)
export const startFresh = () => set(null)

/** The chat the next new one carries on, if any. */
export const carriedChat = () => carried

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useCarried = () => useSyncExternalStore(subscribe, carriedChat)
