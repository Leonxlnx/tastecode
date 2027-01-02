/**
 * The folders projects are kept in, and the context of projects and folders, as the window knows
 * them: a small store outside React, fed by the engine's `folders.state`
 * (engine/folders/service.ts) and asked for the first time when something reads it.
 *
 * What you do shows at once. Until the server has answered all of it, its word on the folders
 * waits: a list that is a step behind would take the last step back for a moment.
 */
import { useSyncExternalStore } from 'react'
import type { ContextOf, FoldersState, ProjectContext, ProjectFolder } from '@yolren/contracts'
import { host } from '../../host'
import { folderName } from '../../places'
import { sayNotice } from '../sidebar/store'
import { foldersIn, pathTo, withMoved } from './tree'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

let state: FoldersState = {
  known: !host.engine,
  available: Boolean(host.engine),
  folders: [],
  places: {},
  contexts: [],
  answered: 0,
}
let asked = 0
let asks = 0
let watching = false
const listeners = new Set<() => void>()
/** What waits for the folder it asked for. */
const makes = new Map<number, (id: string) => void>()
/** Contexts on their way to the server; the one an open sheet waits for; and those that did not
    get there after their sheet was closed. */
const writes = new Map<number, ProjectContext>()
let awaited: number | null = null
const left = new Map<string, ProjectContext>()

const keyOf = (of: ContextOf) => ('folder' in of ? `folder:${of.folder}` : of.project)
const nameOf = (of: ContextOf) =>
  'folder' in of
    ? (state.folders.find((one) => one.id === of.folder)?.name ?? 'a folder')
    : folderName(of.project)

function set(next: FoldersState) {
  state = next
  for (const listener of listeners) listener()
}

if (host.engine) {
  host.on((message) => {
    if (message.type !== 'folders.state') return
    const next = message.state
    const { failed, made } = next
    const was = state
    const behind = next.answered < asked
    set(behind ? { ...next, folders: was.folders, places: was.places } : next)
    if (made && makes.has(made.ask)) {
      const then = makes.get(made.ask)!
      makes.delete(made.ask)
      then(made.id)
    }
    if (next.saved !== undefined) writes.delete(next.saved)
    if (failed && failed.n !== was.failed?.n) {
      if (failed.ask !== undefined) makes.delete(failed.ask)
      // An open sheet says itself why it was not kept. With none the words wait for the next one.
      if (failed.ask !== undefined && failed.ask === awaited) return
      const written = failed.ask === undefined ? undefined : writes.get(failed.ask)
      if (!written) return sayNotice(failed.why)
      writes.delete(failed.ask!)
      left.set(keyOf(written.of), written)
      sayNotice(`The context of ${nameOf(written.of)} was not saved. Open it again to go on.`)
    }
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!watching && host.engine) {
    watching = true
    host.send({ type: 'folders.watch' })
  }
  return () => void listeners.delete(listener)
}

export const useFolders = () => useSyncExternalStore(subscribe, () => state)
export const foldersNow = () => state

/** Shows a change now and asks for it. */
function act(change: Partial<FoldersState>, message: Parameters<typeof host.send>[0]) {
  asked += 1
  set({ ...state, ...change })
  host.send(message)
}

/* ---------- Folders ---------- */

/** Makes a folder, with these projects in it; `then` gets it once it is there. */
export function makeFolder(
  folder: { name: string; parent: string | null },
  projects: readonly string[],
  then: (id: string) => void,
) {
  const ask = ++asks
  makes.set(ask, then)
  act(
    {},
    {
      type: 'folders.save',
      folder: {
        name: folder.name,
        ...(folder.parent === null ? {} : { parent: folder.parent }),
      },
      projects: [...projects],
      ask,
    },
  )
}

/** A new name, icon or color; an empty color or icon takes it off. */
export function changeFolder(id: string, change: { name?: string; icon?: string; color?: string }) {
  const before = state.folders.find((one) => one.id === id)
  if (!before) return
  const { icon, color, ...rest } = { ...before, ...change }
  const folder: ProjectFolder = {
    ...rest,
    ...(icon && icon !== 'folder' ? { icon } : {}),
    ...(color ? { color } : {}),
  }
  const { parent: _, ...told } = folder
  act(
    { folders: state.folders.map((one) => (one === before ? folder : one)) },
    { type: 'folders.save', folder: told },
  )
}

export function moveFolder(id: string, into: string | null, before?: string) {
  act(
    { folders: withMoved(state.folders, id, into, before) },
    { type: 'folders.move', folder: id, into, ...(before === undefined ? {} : { before }) },
  )
}

export function placeProjects(projects: readonly string[], into: string | null) {
  const places = { ...state.places }
  for (const one of projects)
    if (into === null) delete places[one]
    else places[one] = into
  act({ places }, { type: 'folders.place', projects: [...projects], into })
}

/** What is in it goes to where it was. */
export function removeFolder(id: string) {
  const folder = state.folders.find((one) => one.id === id)
  if (!folder) return
  const up = folder.parent
  const inside = foldersIn(state.folders, id).map(({ parent: _, ...one }) =>
    up === undefined ? one : { ...one, parent: up },
  )
  act(
    {
      folders: state.folders
        .filter((one) => one.parent !== id)
        .flatMap((one) => (one === folder ? inside : [one])),
      places: Object.fromEntries(
        Object.entries(state.places).flatMap(([project, at]) =>
          at !== id ? [[project, at]] : up === undefined ? [] : [[project, up]],
        ),
      ),
    },
    { type: 'folders.remove', folder: id },
  )
}

/** The folder that something dragged in from outside of the app is over (folderDrop.ts). */
let dropFolder: string | null = null
const dropListeners = new Set<() => void>()
const subscribeDrop = (listener: () => void) => {
  dropListeners.add(listener)
  return () => void dropListeners.delete(listener)
}
export const useDropFolder = () => useSyncExternalStore(subscribeDrop, () => dropFolder)
export function setDropFolder(id: string | null) {
  if (id === dropFolder) return
  dropFolder = id
  for (const listener of dropListeners) listener()
}

/* ---------- Context ---------- */

export const sameOf = (a: ContextOf, b: ContextOf) =>
  'folder' in a ? 'folder' in b && a.folder === b.folder : 'project' in b && a.project === b.project

export const contextOf = ({ contexts }: FoldersState, of: ContextOf): ProjectContext | undefined =>
  contexts.find((one) => sameOf(one.of, of))

/** What holds there from the folders around it, the outermost first. */
export function contextsAround(
  now: FoldersState,
  of: ContextOf,
): { folder: ProjectFolder; context: ProjectContext }[] {
  const around =
    'folder' in of
      ? pathTo(now.folders, of.folder).slice(0, -1)
      : pathTo(now.folders, now.places[of.project])
  return around.flatMap((folder) => {
    const context = contextOf(now, { folder: folder.id })
    return context ? [{ folder, context }] : []
  })
}

/** Keeps it; what comes of it has this number in `saved` or `failed`. */
export function saveContext(context: ProjectContext): number {
  const ask = ++asks
  awaited = ask
  writes.set(ask, context)
  act({}, { type: 'folders.context', context, ask })
  return ask
}

/** What was written there and never reached the server, once. */
export function takeLeft(of: ContextOf): ProjectContext | undefined {
  const written = left.get(keyOf(of))
  left.delete(keyOf(of))
  return written
}

/** Whether both say the same; none says nothing. */
export const sameContext = (
  a: Pick<ProjectContext, 'text' | 'files'> | undefined,
  b: Pick<ProjectContext, 'text' | 'files'> | undefined,
) => {
  const files = a?.files ?? []
  const others = b?.files ?? []
  return (
    (a?.text ?? '') === (b?.text ?? '') &&
    files.length === others.length &&
    files.every((one, i) => one === others[i])
  )
}

/** Whose context the sheet is open for (ContextSheet.tsx). */
let open: ContextOf | null = null
const openListeners = new Set<() => void>()
const subscribeOpen = (listener: () => void) => {
  openListeners.add(listener)
  return () => void openListeners.delete(listener)
}
export const useContextOpen = () => useSyncExternalStore(subscribeOpen, () => open)
export function showContextOf(of: ContextOf | null) {
  open = of
  awaited = null
  for (const listener of openListeners) listener()
}
