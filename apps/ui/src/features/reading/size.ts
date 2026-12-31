/**
 * How large a chat is read (Settings › Appearance › Chat text): its words and its code together.
 * The sizes themselves are in styles/features/reading.css (`[data-read]`); the prompt bar and the rest of the
 * window keep theirs. Kept in localStorage like the interface's other settings.
 */
import { useSyncExternalStore } from 'react'

export type ReadSize = 'small' | 'medium' | 'large'

export const READ_SIZES: { id: ReadSize; label: string }[] = [
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'large', label: 'Large' },
]

const KEY = 'yolren.chat.text'

const read = (): ReadSize => {
  try {
    const kept = localStorage.getItem(KEY)
    return kept === 'small' || kept === 'large' ? kept : 'medium'
  } catch {
    return 'medium'
  }
}

let size = read()
const listeners = new Set<() => void>()

/** On the page's root: a chat and what a panel shows of one follow it without being drawn again. */
function show(next: ReadSize) {
  size = next
  if (next === 'medium') delete document.documentElement.dataset['read']
  else document.documentElement.dataset['read'] = next
  for (const listener of listeners) listener()
}
show(size)

export function setReadSize(next: ReadSize) {
  if (next === size) return
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // Not kept: it holds for this window.
  }
  show(next)
}

// Changed in another window of the app.
addEventListener('storage', (e) => {
  if ((e.key === null || e.key === KEY) && read() !== size) show(read())
})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const readSize = () => size
export const useReadSize = () => useSyncExternalStore(subscribe, () => size)
