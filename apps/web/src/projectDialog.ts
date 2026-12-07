/**
 * Whether the New project dialog is up, and which kind it opens on: a small store outside
 * React, so the sidebar's module, the project menu's Clone a repository… and search can
 * all open it. The dialog itself (NewProject.tsx) loads the first time it's opened.
 */
import { useSyncExternalStore } from 'react'

// Holds the window's state (and its line to the host): swapped in place by the dev
// server's hot update it would start over empty, so the chats and what's open in them
// vanished until a reload. A change here reloads the page instead (the host keeps it all).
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

/** Opens the dialog (each opening fresh: `run`). */
export const openNewProject = (kind: ProjectKind = 'empty') =>
  set({ open: true, kind, run: state.run + 1 })

export const closeNewProject = () => set({ open: false })
