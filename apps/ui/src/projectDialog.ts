import { useSyncExternalStore } from 'react'
import { lastKind } from './features/projects/address'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type ProjectKind = 'empty' | 'clone' | 'folder'

/** `folder`: the folder of the sidebar it goes into; null for the top of the list. */
type State = { open: boolean; kind: ProjectKind; folder: string | null; run: number }
let state: State = { open: false, kind: 'empty', folder: null, run: 0 }
const listeners = new Set<() => void>()

function set(change: Partial<State>) {
  state = { ...state, ...change }
  for (const listener of listeners) listener()
}

export const useNewProject = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )

export const openNewProject = (kind: ProjectKind = lastKind(), folder: string | null = null) =>
  set({ open: true, kind, folder, run: state.run + 1 })

export const closeNewProject = () => set({ open: false })
