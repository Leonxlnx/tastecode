/**
 * Creatify, the chat box's switch for creative work: a message sent with it on carries a
 * marker the server takes off, putting a note behind the words that names the creative
 * skills TasteCode ships, so the agent uses the one that fits.
 *
 * As the classic client kept it (apps/web `App.tsx`, `setThreadDesignMode`): on or off for each
 * chat, kept on this machine; New chat's box has its own, which goes with the chat it starts
 * (that chat keeps Creatify on), and the next new chat starts without it.
 */
import { useSyncExternalStore } from 'react'
import { CREATIFY_PATH, type ChatPart } from '@yolren/contracts'

// Holds the window's state: a hot update would start it over and forget New chat's.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const KEY = 'yolren.creatify'
/** The most chats it remembers, newest kept. */
const KEPT = 200
/** New chat's box, which has no chat yet. */
const NEW = ''

function load(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

let on = new Set(load())
const listeners = new Set<() => void>()

function set(next: Set<string>) {
  on = next
  try {
    localStorage.setItem(KEY, JSON.stringify([...on].filter((id) => id !== NEW).slice(-KEPT)))
  } catch {
    // Not kept: it lasts until the app closes.
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Whether Creatify is on in a chat's box (null: New chat's). */
export const useCreatify = (chat: string | null) =>
  useSyncExternalStore(subscribe, () => on.has(chat ?? NEW))

export const isCreatify = (chat: string | null) => on.has(chat ?? NEW)

export function setCreatify(chat: string | null, value: boolean) {
  const id = chat ?? NEW
  if (on.has(id) === value) return
  const next = new Set(on)
  if (value) next.add(id)
  else next.delete(id)
  set(next)
}

/** New chat sent its first message: the chat it started keeps Creatify, New chat's goes. */
export function creatifyStarted(chat: string) {
  if (!on.has(NEW)) return
  const next = new Set(on)
  next.delete(NEW)
  next.add(chat)
  set(next)
}

/** A message with Creatify on: its marker goes with it, as a file that is none. */
export const withCreatify = (parts: ChatPart[]): ChatPart[] => [
  ...parts,
  { file: { name: 'Creatify', path: CREATIFY_PATH } },
]

/** The same without its marker, for a box: it has the switch, and no file was attached. */
export const withoutCreatify = (parts: ChatPart[]): ChatPart[] =>
  parts.filter((part) => !('file' in part && part.file.path === CREATIFY_PATH))
