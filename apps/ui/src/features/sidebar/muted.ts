/**
 * The chats you muted (a chat's menu in the sidebar): no notification of theirs is shown and
 * the taskbar doesn't flash for them; what waits in them still counts on the badge and in the
 * list. Kept on this computer, for every window of the app.
 */
import { useSyncExternalStore } from 'react'

const KEY = 'yolren.chats.muted'
/** The most kept: the newest stay (a chat deleted elsewhere leaves its id behind). */
const MOST = 500

function load(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

let muted = new Set(load())
const listeners = new Set<() => void>()

export const isMuted = (chat: string) => muted.has(chat)
export const useMuted = (chat: string | null) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => chat !== null && muted.has(chat),
  )

export function setMuted(chat: string, on: boolean) {
  if (muted.has(chat) === on) return
  // As another window left it, with this change.
  const kept = load().filter((id) => id !== chat)
  if (on) kept.push(chat)
  muted = new Set(kept.slice(-MOST))
  localStorage.setItem(KEY, JSON.stringify([...muted]))
  for (const listener of listeners) listener()
}

addEventListener('storage', (e) => {
  if (e.key !== KEY) return
  muted = new Set(load())
  for (const listener of listeners) listener()
})
