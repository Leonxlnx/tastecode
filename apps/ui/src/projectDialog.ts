import { useSyncExternalStore } from 'react'
import { lastKind } from './features/projects/address'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type ProjectKind = 'empty' | 'clone' | 'folder'

type State = { open: boolean; kind: ProjectKind; run: number }
let state: State = { open: false, kind: 'empty', run: 0 }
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

export const openNewProject = (kind: ProjectKind = lastKind()) =>
  set({ open: true, kind, run: state.run + 1 })

export const closeNewProject = () => set({ open: false })
