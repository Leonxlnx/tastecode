/**
 * Memory as the window knows it: a small store outside React, fed by the engine's
 * `memories.state` (engine/memories/service.ts) and asked for the first time when something reads
 * it. Settings has the page (settings/Memories.tsx); a project's menu and a chat's info lead there,
 * at that project, and the line in the chat (chat/Remembered.tsx) says what was kept there.
 *
 * One removed in Settings leaves every view at once and can be had back for a moment; only then is
 * the server told. The page tells it the moment it is left, so no message goes out in between.
 */
import { useSyncExternalStore } from 'react'
import type { MemoriesState, Memory } from '@yolren/contracts'
import { host } from '../../host'
import { askSettings } from '../../settingsAsk'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** As the server takes them (packages/contracts, `MEMORIES_MAX`, `MEMORY_TEXT_MAX`). */
export const MOST = 20
export const LONGEST = 300

/** How long one that was removed can be had back. */
export const UNDO_MS = 8000

/** `leaving`: those on their way out. They stand in the list still, for their place in it. */
export type Memories = MemoriesState & { leaving: ReadonlySet<number> }

let state: Memories = {
  known: !host.engine,
  available: Boolean(host.engine),
  on: true,
  list: [],
  leaving: new Set(),
}
let byId = new Map<number, Memory>()
/** Removed here, and not told to the server yet. */
const undoable = new Map<number, ReturnType<typeof setTimeout>>()
let watching = false
const listeners = new Set<() => void>()

function set(change: Partial<Memories>) {
  state = { ...state, ...change }
  byId = new Map(state.list.filter((one) => !state.leaving.has(one.id)).map((one) => [one.id, one]))
  for (const listener of listeners) listener()
}

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'memories.state') return
    const { failed } = message.memories
    let { leaving } = state
    // It is there still: its row comes back, with why. Removed once more since, it is asked for again
    // only when its Undo is over.
    if (failed?.what === 'remove' && failed.id !== undefined && !undoable.has(failed.id))
      leaving = without(leaving, failed.id)
    // `failed` and `saving` are absent once they are over.
    state = { ...message.memories, leaving }
    set({})
  })
}

const without = (ids: ReadonlySet<number>, id: number) =>
  new Set([...ids].filter((one) => one !== id))

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'memories.watch' })
  }
  return () => void listeners.delete(listener)
}

export const useMemories = () => useSyncExternalStore(subscribe, () => state)
/** Whether the ways to the page are there: until the list is read, as if there were a memory, so that a
    menu opened for the first time doesn't grow. Only an older server has none. */
export const useMemoryOffered = () => useSyncExternalStore(subscribe, () => state.available)
/** Whether what is remembered has been read, and there is something to say about it. */
export const useHasMemory = () =>
  useSyncExternalStore(subscribe, () => state.known && state.available)
/** One of them as it is now; undefined once it is removed, and until they have been read. */
export const useMemory = (id: number) => useSyncExternalStore(subscribe, () => byId.get(id))

const holdsIn = (project: string) => {
  let count = 0
  for (const one of byId.values())
    if (one.project === undefined || one.project === project) count += 1
  return count
}
/** How many hold in a chat of this project; null while none is told to an agent. */
export const useHeldIn = (project: string) =>
  useSyncExternalStore(subscribe, () => (state.on ? holdsIn(project) : null))

/** Reads the list again after a read that failed. */
export const readMemories = () => host.send({ type: 'memories.watch' })
export const switchMemory = (on: boolean) => host.send({ type: 'memories.switch', on })

/** `project` absent: for every project. */
export function saveMemory(memory: { id?: number; text: string; project?: string | undefined }) {
  const { project, ...rest } = memory
  const before = memory.id === undefined ? undefined : byId.get(memory.id)
  // What is on its way out in that place makes room first, and can't be found there as the same words.
  if (!before || before.project !== project)
    for (const one of state.list) if (one.project === project && undoable.has(one.id)) tell(one.id)
  host.send({
    type: 'memories.save',
    memory: { ...rest, ...(project === undefined ? {} : { project }) },
  })
}

/** At once, without a way back here: the line in the chat says so itself. */
export const removeMemory = (id: number) => host.send({ type: 'memories.remove', memory: id })

/** `held`: whether someone is at its Undo; then it stays a little longer. */
export function removeWithUndo(id: number, held: () => boolean) {
  const over = () => {
    if (held()) undoable.set(id, setTimeout(over, 1000))
    else tell(id)
  }
  clearTimeout(undoable.get(id))
  undoable.set(id, setTimeout(over, UNDO_MS))
  set({ leaving: new Set([...state.leaving, id]) })
}

export function undoRemoving(id: number) {
  if (!undoable.has(id)) return
  clearTimeout(undoable.get(id))
  undoable.delete(id)
  set({ leaving: without(state.leaving, id) })
}

function tell(id: number) {
  clearTimeout(undoable.get(id))
  undoable.delete(id)
  removeMemory(id)
}

/** Nobody can press Undo any more. */
export function finishRemoving() {
  undoable.forEach((_, id) => tell(id))
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', finishRemoving)

/* ---------- Settings, at a project ---------- */

/** `project` absent: for every project. */
type Asked = { project?: string | undefined; n: number }
let asked: Asked = { n: 0 }
let taken = 0
const askListeners = new Set<() => void>()
const subscribeAsked = (listener: () => void) => {
  askListeners.add(listener)
  return () => void askListeners.delete(listener)
}
export const useMemoryAsked = () => useSyncExternalStore(subscribeAsked, () => asked)

/** Opens Settings, Memory, at a project. */
export function showMemoryOf(project?: string) {
  asked = { project, n: asked.n + 1 }
  for (const listener of askListeners) listener()
  askSettings('memory')
}

/** What the page was asked for, once: a page drawn again later stays where it is. */
export function takeMemoryAsked(): Asked | undefined {
  if (asked.n === taken) return undefined
  taken = asked.n
  return asked
}
