/**
 * A side chat you delete leaves the list at once and is deleted a little later, so Undo can
 * bring it back. Kept for the window, not the pane: closing the panel doesn't cut the time
 * short, and closing the window deletes it then.
 */
import { useSyncExternalStore } from 'react'
import { deleteChat } from '../../chat/store'

export const UNDO_MS = 10_000

type Going = { id: string; title: string }
let going: Going | null = null
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: Going | null) {
  clearTimeout(timer)
  going = next
  for (const listener of listeners) listener()
}

function deleteNow() {
  const gone = going
  if (!gone) return
  // Out of the chats first: with `going` cleared before, its row would come back for a moment.
  deleteChat(gone.id)
  set(null)
}

export function deleteLater(chat: Going) {
  deleteNow()
  set({ id: chat.id, title: chat.title })
  timer = setTimeout(deleteNow, UNDO_MS)
}

export const undoDelete = () => set(null)

window.addEventListener('pagehide', deleteNow)

export const useGoing = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => going,
  )
